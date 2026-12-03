const nodemailer = require('nodemailer');

const DEFAULT_SMTP_CONNECTION_TIMEOUT_MS = 5000;
const DEFAULT_SMTP_GREETING_TIMEOUT_MS = 5000;
const DEFAULT_SMTP_SOCKET_TIMEOUT_MS = 8000;

const sendEmail = async (options) => {
  // 1. Log into configured SMTP transport with bounded network timeouts
  const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: process.env.EMAIL_PORT,
    secure: true,
    connectionTimeout: Number(process.env.SMTP_CONNECTION_TIMEOUT_MS) || DEFAULT_SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: Number(process.env.SMTP_GREETING_TIMEOUT_MS) || DEFAULT_SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: Number(process.env.SMTP_SOCKET_TIMEOUT_MS) || DEFAULT_SMTP_SOCKET_TIMEOUT_MS,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });

  // 2. Draft the email
  const mailOptions = {
    from: `"Coloured Corners Admin" <${process.env.EMAIL_USER}>`,
    to: options.email,
    subject: options.subject,
    text: options.message,
  };

  // 3. Send it!
  await transporter.sendMail(mailOptions);
};

module.exports = sendEmail;
