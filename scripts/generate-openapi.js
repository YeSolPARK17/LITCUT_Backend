require('../config/env').loadEnv();

const fs = require('fs');
const path = require('path');
const swaggerSpec = require('../swagger/index');

const outputPath = path.join(__dirname, '..', 'openapi.json');

fs.writeFileSync(outputPath, `${JSON.stringify(swaggerSpec, null, 2)}\n`);

console.log(`OpenAPI spec written to ${outputPath}`);
