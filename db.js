const mysql = require('mysql2/promise');
require('dotenv').config();

const requiredEnv = [
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
];

const missingEnv = requiredEnv.filter(
  (key) => !process.env[key] || !process.env[key].trim()
);

if (missingEnv.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnv.join(', ')}`
  );
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'login_db',
  waitForConnections: true,
  connectionLimit: 10,
});

module.exports = pool;
