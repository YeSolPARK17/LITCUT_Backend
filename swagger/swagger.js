const swaggerJsdoc = require('swagger-jsdoc');

const publicBaseUrl = process.env.PUBLIC_BASE_URL || '/';

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Contents API',
      version: '1.0.0',
      description: '영화·드라마 콘텐츠 목록 API 명세',
    },
    servers: [
      {
        url: publicBaseUrl,
        description: '현재 서버',
      },
    ],
  },
  apis: ['./routes/*.js'],
};

module.exports = swaggerJsdoc(options);
