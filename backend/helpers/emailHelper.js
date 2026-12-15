const { Resend } = require('resend');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const BACKEND_DEFAULT_URL = 'https://ecointercambio-backend-0ts7.onrender.com';
const FRONTEND_DEFAULT_URL = 'https://reutiles.onrender.com';
const FROM_DEFAULT = process.env.EMAIL_FROM || 'ReÚtiles <onboarding@resend.dev>';

const resend = new Resend(process.env.RESEND_API_KEY);

const enviarCorreo = async ({ to, subject, html }) => {
  if (!process.env.RESEND_API_KEY) {
    throw new Error('Falta configurar RESEND_API_KEY en Render');
  }

  const { data, error } = await resend.emails.send({
    from: FROM_DEFAULT,
    to,
    subject,
    html
  });

  if (error) {
    console.error('❌ Error de Resend:', error);
    throw new Error(error.message || 'No se pudo enviar el correo');
  }

  console.log('✅ Correo enviado con éxito via Resend:', data?.id);
  return data;
};

const sendVerificationEmail = async (email, nickname, token) => {
  const backendURL = process.env.BACKEND_URL || BACKEND_DEFAULT_URL;
  const urlVerificacion = `${backendURL}/api/auth/verify?token=${token}`;

  await enviarCorreo({
    to: email,
    subject: '¡Bienvenido a ReÚtiles! Verifica tu cuenta',
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #16a34a; text-align: center;">¡Hola, ${nickname}!</h2>
        <p>Gracias por registrarte en <strong>ReÚtiles</strong>, la plataforma escolar de ecointercambio.</p>
        <p>Para activar tu cuenta y empezar a intercambiar tus útiles escolares, confirma tu correo aquí:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${urlVerificacion}" style="background-color: #16a34a; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">Verificar mi cuenta</a>
        </div>
      </div>
    `
  });
};

const sendResetPasswordEmail = async (email, token) => {
  const frontendURL = process.env.FRONTEND_URL || FRONTEND_DEFAULT_URL;
  const urlReset = `${frontendURL}/reset-password.html?token=${token}`;

  await enviarCorreo({
    to: email,
    subject: '🔒 Restablecer tu contraseña en ReÚtiles',
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #2563eb; text-align: center;">Recuperación de Contraseña</h2>
        <p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en ReÚtiles.</p>
        <p>Haz clic en el botón de abajo para elegir una nueva contraseña segura:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${urlReset}" style="background-color: #2563eb; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">Restablecer Contraseña</a>
        </div>
      </div>
    `
  });
};

const sendTwoFactorEmail = async (email, codigo) => {
  await enviarCorreo({
    to: email,
    subject: '🔐 Tu código de verificación en dos pasos — ReÚtiles',
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #16a34a; text-align: center;">Verificación en Dos Pasos</h2>
        <p>Usa este código de 6 dígitos para completar tu inicio de sesión en <strong>ReÚtiles</strong>. Expira en 10 minutos:</p>
        <div style="text-align: center; margin: 25px 0;">
          <span style="display: inline-block; font-size: 28px; letter-spacing: 6px; font-weight: bold; background: #f3f4f6; padding: 12px 24px; border-radius: 8px; color: #111827;">${codigo}</span>
        </div>
        <p style="color: #6b7280; font-size: 13px;">Si no intentaste iniciar sesión, ignora este mensaje.</p>
      </div>
    `
  });
};

module.exports = {
  sendVerificationEmail,
  sendResetPasswordEmail,
  sendTwoFactorEmail
};