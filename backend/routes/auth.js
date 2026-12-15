const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const {
  sendVerificationEmail,
  sendResetPasswordEmail,
  sendTwoFactorEmail
} = require('../helpers/emailHelper');

async function verificarTurnstile(token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;

  const params = new URLSearchParams();
  params.append('secret', secret);
  params.append('response', token);

  const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: params
  });
  const data = await resp.json();
  return Boolean(data.success);
}

router.post('/register', async (req, res) => {
  try {
    const { nickname, email, password, turnstileToken, dos_pasos_activo } = req.body;

    if (turnstileToken !== undefined || process.env.REQUIRE_REGISTER_TURNSTILE === 'true') {
      const captchaValido = await verificarTurnstile(turnstileToken);
      if (!captchaValido) {
        return res.status(400).json({ error: 'Verifica el CAPTCHA antes de registrarte.' });
      }
    }

    if (!nickname || !email || !password) {
      return res.status(400).json({ error: 'Completa todos los campos.' });
    }

    const [existente] = await db.query('SELECT id FROM usuarios WHERE email = ?', [email]);
    if (existente.length > 0) {
      return res.status(409).json({ error: 'Ese correo ya está registrado.' });
    }

    const activar2FA = dos_pasos_activo ? 1 : 0;
    const passwordHash = await bcrypt.hash(password, 10);
    const tokenVerificacion = crypto.randomBytes(32).toString('hex');

    await db.query(
      `INSERT INTO usuarios (nickname, email, password, verificado, token_verificacion, dos_pasos_activo)
       VALUES (?, ?, ?, 0, ?, ?)`,
      [nickname, email, passwordHash, tokenVerificacion, activar2FA]
    );

    await sendVerificationEmail(email, nickname, tokenVerificacion);

    return res.status(201).json({
      message: 'Registro exitoso. Revisa tu correo para verificar tu cuenta.',
      dos_pasos_activo: Boolean(activar2FA)
    });
  } catch (error) {
    console.error('❌ Error en /register:', error);
    return res.status(500).json({ error: 'No se pudo completar el registro.' });
  }
});

router.get('/verify', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) {
      return res.status(400).send('Token de verificación faltante.');
    }

    const [usuarios] = await db.query(
      'SELECT id FROM usuarios WHERE token_verificacion = ?',
      [token]
    );

    if (usuarios.length === 0) {
      return res.status(400).send('Token inválido o ya utilizado.');
    }

    await db.query(
      'UPDATE usuarios SET verificado = 1, token_verificacion = NULL WHERE id = ?',
      [usuarios[0].id]
    );

    const frontendURL = process.env.FRONTEND_URL || 'https://reutiles.onrender.com';
    return res.redirect(`${frontendURL}/login.html?verified=1`);
  } catch (error) {
    console.error('❌ Error en /verify:', error);
    return res.status(500).send('Error al verificar la cuenta.');
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password, turnstileToken } = req.body;

    const captchaValido = await verificarTurnstile(turnstileToken);
    if (!captchaValido) {
      return res.status(400).json({ error: 'Verifica el CAPTCHA antes de continuar.' });
    }

    if (!email || !password) {
      return res.status(400).json({ error: 'Ingresa tu correo y contraseña.' });
    }

    const [usuarios] = await db.query(
      `SELECT id, nickname, email, password, verificado, dos_pasos_activo
       FROM usuarios WHERE email = ?`,
      [email]
    );

    if (usuarios.length === 0) {
      return res.status(401).json({ error: 'Credenciales incorrectas.' });
    }

    const usuario = usuarios[0];
    const passwordOk = await bcrypt.compare(password, usuario.password);
    if (!passwordOk) {
      return res.status(401).json({ error: 'Credenciales incorrectas.' });
    }

    if (!usuario.verificado) {
      return res.status(403).json({ error: 'Primero verifica tu correo electrónico.' });
    }

    if (Number(usuario.dos_pasos_activo) === 1) {
      const codigo = String(crypto.randomInt(100000, 999999));
      const expira = new Date(Date.now() + 10 * 60 * 1000);

      await db.query(
        'UPDATE usuarios SET codigo_2fa = ?, expira_2fa = ? WHERE id = ?',
        [codigo, expira, usuario.id]
      );

      await sendTwoFactorEmail(usuario.email, codigo);

      return res.json({
        requires2FA: true,
        userId: usuario.id,
        email: usuario.email,
        message: 'Te enviamos un código de 6 dígitos a tu correo.'
      });
    }

    return res.json({
      requires2FA: false,
      userId: usuario.id,
      nickname: usuario.nickname,
      user: {
        id: usuario.id,
        nickname: usuario.nickname,
        email: usuario.email,
        dos_pasos_activo: false
      }
    });
  } catch (error) {
    console.error('❌ Error en /login:', error);
    return res.status(500).json({ error: 'Error al iniciar sesión.' });
  }
});

router.post('/verify-2fa', async (req, res) => {
  try {
    const { userId, email, codigo } = req.body;
    if ((!userId && !email) || !codigo) {
      return res.status(400).json({ error: 'Ingresa el código de 6 dígitos.' });
    }

    const [usuarios] = userId
      ? await db.query(
          'SELECT id, nickname, email, codigo_2fa, expira_2fa FROM usuarios WHERE id = ?',
          [userId]
        )
      : await db.query(
          'SELECT id, nickname, email, codigo_2fa, expira_2fa FROM usuarios WHERE email = ?',
          [email]
        );

    if (usuarios.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const usuario = usuarios[0];
    const ahora = new Date();

    if (
      !usuario.codigo_2fa ||
      usuario.codigo_2fa !== String(codigo).trim() ||
      !usuario.expira_2fa ||
      new Date(usuario.expira_2fa) < ahora
    ) {
      return res.status(400).json({ error: 'Código inválido o expirado.' });
    }

    await db.query(
      'UPDATE usuarios SET codigo_2fa = NULL, expira_2fa = NULL WHERE id = ?',
      [usuario.id]
    );

    return res.json({
      userId: usuario.id,
      nickname: usuario.nickname,
      user: {
        id: usuario.id,
        nickname: usuario.nickname,
        email: usuario.email,
        dos_pasos_activo: true
      }
    });
  } catch (error) {
    console.error('❌ Error en /verify-2fa:', error);
    return res.status(500).json({ error: 'Error al verificar el código 2FA.' });
  }
});

router.get('/2fa-status', async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) {
      return res.status(400).json({ error: 'Falta userId.' });
    }

    const [usuarios] = await db.query(
      'SELECT id, email, dos_pasos_activo FROM usuarios WHERE id = ?',
      [userId]
    );

    if (usuarios.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    return res.json({
      dos_pasos_activo: Number(usuarios[0].dos_pasos_activo) === 1,
      email: usuarios[0].email
    });
  } catch (error) {
    console.error('❌ Error en GET /2fa-status:', error);
    return res.status(500).json({ error: 'No se pudo consultar el estado del 2FA.' });
  }
});

router.post('/toggle-2fa', async (req, res) => {
  try {
    const { userId, activar, password } = req.body;
    if (!userId || typeof activar !== 'boolean' || !password) {
      return res.status(400).json({
        error: 'Indica userId, el estado deseado y tu contraseña actual.'
      });
    }

    const [usuarios] = await db.query(
      'SELECT id, password FROM usuarios WHERE id = ?',
      [userId]
    );

    if (usuarios.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    const passwordOk = await bcrypt.compare(password, usuarios[0].password);
    if (!passwordOk) {
      return res.status(401).json({ error: 'Contraseña incorrecta.' });
    }

    const nuevoEstado = activar ? 1 : 0;
    await db.query(
      'UPDATE usuarios SET dos_pasos_activo = ?, codigo_2fa = NULL, expira_2fa = NULL WHERE id = ?',
      [nuevoEstado, usuarios[0].id]
    );

    return res.json({
      dos_pasos_activo: activar,
      message: activar
        ? 'Verificación en dos pasos activada para futuros inicios de sesión.'
        : 'Verificación en dos pasos desactivada.'
    });
  } catch (error) {
    console.error('❌ Error en POST /toggle-2fa:', error);
    return res.status(500).json({ error: 'No se pudo actualizar la configuración 2FA.' });
  }
});

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Ingresa tu correo electrónico.' });
    }

    const [usuarios] = await db.query('SELECT id, email FROM usuarios WHERE email = ?', [email]);
    if (usuarios.length === 0) {
      return res.json({
        message: 'Si el correo está registrado, enviamos un enlace de recuperación.'
      });
    }

    const tokenReset = crypto.randomBytes(32).toString('hex');
    const expiraReset = new Date(Date.now() + 30 * 60 * 1000);

    await db.query(
      'UPDATE usuarios SET token_reset = ?, expira_reset = ? WHERE id = ?',
      [tokenReset, expiraReset, usuarios[0].id]
    );

    await sendResetPasswordEmail(usuarios[0].email, tokenReset);

    return res.json({
      message: 'Te enviamos un enlace para restablecer tu contraseña.'
    });
  } catch (error) {
    console.error('❌ Error al enviar correo de recuperación:', error);
    return res.status(500).json({ error: 'Hubo un problema al enviar el correo.' });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) {
      return res.status(400).json({ error: 'Datos incompletos.' });
    }

    const [usuarios] = await db.query(
      'SELECT id, expira_reset FROM usuarios WHERE token_reset = ?',
      [token]
    );

    if (usuarios.length === 0) {
      return res.status(400).json({ error: 'Enlace inválido o ya utilizado.' });
    }

    if (usuarios[0].expira_reset && new Date(usuarios[0].expira_reset) < new Date()) {
      return res.status(400).json({ error: 'El enlace de recuperación expiró.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    await db.query(
      'UPDATE usuarios SET password = ?, token_reset = NULL, expira_reset = NULL WHERE id = ?',
      [passwordHash, usuarios[0].id]
    );

    return res.json({ message: 'Contraseña actualizada correctamente.' });
  } catch (error) {
    console.error('❌ Error en /reset-password:', error);
    return res.status(500).json({ error: 'No se pudo restablecer la contraseña.' });
  }
});

module.exports = router;