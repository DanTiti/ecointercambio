const express = require('express');
const router = express.Router();
const db = require('../db');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const {
  sendVerificationEmail,
  sendResetPasswordEmail,
  sendTwoFactorEmail
} = require('../helpers/emailHelper');

const REGEX_PASSWORD = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z]).{8,}$/;

function generarCodigo2FA() {
  return crypto.randomInt(100000, 999999).toString();
}

router.post('/register', async (req, res) => {
  const nickname = String(req.body.nickname || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!nickname || !email || !password) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios' });
  }

  if (!REGEX_PASSWORD.test(password)) {
    return res.status(400).json({
      error: 'La contraseña debe tener al menos 8 caracteres, incluyendo una letra mayúscula, una minúscula y un número.'
    });
  }

  try {
    const [existingUser] = await db.query(
      'SELECT id FROM usuarios WHERE email = ?',
      [email]
    );

    if (existingUser && existingUser.length > 0) {
      return res.status(400).json({ error: 'El correo electrónico ya está registrado.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const tokenVerificacion = crypto.randomBytes(32).toString('hex');

    await db.query(
      'INSERT INTO usuarios (nickname, email, password, token_verificacion, verificado, dos_pasos_activo) VALUES (?, ?, ?, ?, 0, 1)',
      [nickname, email, hashedPassword, tokenVerificacion]
    );

    try {
      await sendVerificationEmail(email, nickname, tokenVerificacion);
      return res.status(200).json({
        message: 'Usuario registrado con éxito. Por favor, revisa tu correo electrónico para verificar tu cuenta.'
      });
    } catch (mailErr) {
      console.error('❌ Error al enviar el correo de verificación:', mailErr);
      return res.status(201).json({
        message: 'Usuario registrado, pero hubo un problema al enviar el correo de activación. Contacta al administrador.'
      });
    }
  } catch (err) {
    console.error('--- ERROR CRÍTICO EN REGISTRO ---');
    console.error(err);
    return res.status(500).json({ error: 'Error en el servidor', detalle: err.message });
  }
});

router.get('/verify', async (req, res) => {
  const { token } = req.query;

  if (!token) {
    return res.status(400).send('<h1>Error</h1><p>Token de verificación no proporcionado.</p>');
  }

  try {
    const [rows] = await db.query(
      'SELECT id, email FROM usuarios WHERE token_verificacion = ?',
      [token]
    );

    if (!rows || rows.length === 0) {
      return res.status(400).send('<h1>Enlace inválido</h1><p>El token es incorrecto o el correo ya fue verificado.</p>');
    }

    const usuario = rows[0];

    await db.query(
      'UPDATE usuarios SET verificado = 1, token_verificacion = NULL WHERE id = ?',
      [usuario.id]
    );

    const io = req.app.get('io');
    if (io) {
      io.emit(`verificado-${usuario.email}`, { verificado: true });
    }

    return res.send(`
      <div style="font-family: sans-serif; text-align: center; margin-top: 50px; padding: 20px;">
        <h1 style="color: #16a34a;">🌱 ¡Cuenta Verificada!</h1>
        <p>Tu correo ha sido confirmado. Si tienes la pestaña de la aplicación abierta, verás que ya avanzó automáticamente.</p>
        <p style="color: #666; font-size: 14px;">Ya puedes cerrar esta ventana.</p>
      </div>
    `);
  } catch (err) {
    console.error('❌ Error en la verificación de cuenta:', err);
    return res.status(500).send('<h1>Error en el servidor</h1><p>Hubo un problema al procesar la verificación.</p>');
  }
});

router.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!email || !password) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios' });
  }

  try {
    const [results] = await db.query(
      'SELECT * FROM usuarios WHERE email = ?',
      [email]
    );

    if (results.length === 0) {
      return res.status(401).json({ error: 'Usuario no encontrado o datos incorrectos' });
    }

    const user = results[0];

    if (Number(user.verificado) === 0) {
      return res.status(403).json({
        error: 'Por favor, verifica tu correo electrónico antes de iniciar sesión.'
      });
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return res.status(401).json({ error: 'Contraseña incorrecta' });
    }

    const usa2FA = user.dos_pasos_activo === undefined || Number(user.dos_pasos_activo) === 1;

    if (usa2FA) {
      const codigo = generarCodigo2FA();
      const expira = new Date(Date.now() + 10 * 60 * 1000);

      await db.query(
        'UPDATE usuarios SET codigo_2fa = ?, expira_2fa = ? WHERE id = ?',
        [codigo, expira, user.id]
      );

      if (typeof sendTwoFactorEmail === 'function') {
        await sendTwoFactorEmail(user.email, codigo);
      }

      return res.status(200).json({
        requiere2FA: true,
        email: user.email,
        message: 'Te enviamos un código de verificación de 6 dígitos a tu correo.'
      });
    }

    return res.status(200).json({
      message: 'Login exitoso',
      userId: user.id,
      nickname: user.nickname
    });
  } catch (err) {
    console.error('Error en Login:', err);
    return res.status(500).json({ error: 'Error interno en el servidor' });
  }
});

router.post('/verify-2fa', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const codigo = String(req.body.codigo || '').trim();

  if (!email || !codigo) {
    return res.status(400).json({ error: 'Correo y código de verificación son obligatorios.' });
  }

  try {
    const [rows] = await db.query(
      'SELECT id, nickname, codigo_2fa, expira_2fa FROM usuarios WHERE email = ?',
      [email]
    );

    if (!rows || rows.length === 0) {
      return res.status(401).json({ error: 'Usuario no encontrado.' });
    }

    const user = rows[0];

    if (!user.codigo_2fa || user.codigo_2fa !== codigo) {
      return res.status(401).json({ error: 'Código de verificación incorrecto.' });
    }

    if (!user.expira_2fa || new Date(user.expira_2fa) < new Date()) {
      return res.status(400).json({ error: 'El código de verificación ha expirado. Inicia sesión de nuevo.' });
    }

    await db.query(
      'UPDATE usuarios SET codigo_2fa = NULL, expira_2fa = NULL WHERE id = ?',
      [user.id]
    );

    return res.status(200).json({
      message: 'Verificación en dos pasos exitosa',
      userId: user.id,
      nickname: user.nickname
    });
  } catch (err) {
    console.error('❌ Error en verify-2fa:', err);
    return res.status(500).json({ error: 'Error interno en el servidor' });
  }
});

router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();

  if (!email) {
    return res.status(400).json({ error: 'El correo electrónico es obligatorio.' });
  }

  try {
    const [rows] = await db.query(
      'SELECT id FROM usuarios WHERE email = ?',
      [email]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'No existe ninguna cuenta registrada con este correo.' });
    }

    const tokenRecuperacion = crypto.randomBytes(32).toString('hex');

    await db.query(
      'UPDATE usuarios SET token_recuperacion = ? WHERE id = ?',
      [tokenRecuperacion, rows[0].id]
    );

    try {
      await sendResetPasswordEmail(email, tokenRecuperacion);
      return res.status(200).json({
        message: 'Te hemos enviado un enlace a tu correo electrónico para restablecer tu contraseña.'
      });
    } catch (mailErr) {
      console.error('❌ Error al enviar correo de recuperación:', mailErr);
      return res.status(500).json({
        error: 'Hubo un problema al enviar el correo. Inténtalo más tarde.',
        detalle: mailErr.message
      });
    }
  } catch (err) {
    console.error('❌ Error en forgot-password:', err);
    return res.status(500).json({ error: 'Error en el servidor', detalle: err.message });
  }
});

router.post('/reset-password', async (req, res) => {
  const token = String(req.body.token || '').trim();
  const password = String(req.body.password || '');

  if (!token || !password) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
  }

  if (!REGEX_PASSWORD.test(password)) {
    return res.status(400).json({
      error: 'La nueva contraseña debe tener al menos 8 caracteres, incluyendo una letra mayúscula, una minúscula y un número.'
    });
  }

  try {
    const [rows] = await db.query(
      'SELECT id FROM usuarios WHERE token_recuperacion = ?',
      [token]
    );

    if (!rows || rows.length === 0) {
      return res.status(400).json({ error: 'El enlace de recuperación es inválido o ya ha expirado.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await db.query(
      'UPDATE usuarios SET password = ?, token_recuperacion = NULL WHERE id = ?',
      [hashedPassword, rows[0].id]
    );

    return res.status(200).json({
      message: '¡Tu contraseña ha sido actualizada con éxito! Ya puedes iniciar sesión.'
    });
  } catch (err) {
    console.error('❌ Error en reset-password:', err);
    return res.status(500).json({ error: 'Error en el servidor', detalle: err.message });
  }
});

module.exports = router;