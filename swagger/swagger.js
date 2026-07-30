const swaggerJsdoc = require('swagger-jsdoc');

const publicBaseUrl = process.env.PUBLIC_BASE_URL || '/';

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Contents API',
      version: '1.0.0',
      description: 'Movie and drama content list API documentation',
    },
    servers: [
      {
        url: publicBaseUrl,
        description: 'Current server',
      },
    ],
  },
  apis: ['./routes/*.js'],
};

module.exports = swaggerJsdoc(options);
