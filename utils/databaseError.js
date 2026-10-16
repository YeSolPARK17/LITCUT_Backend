const errorResponse = require('./errorResponse');
const { logException } = require('./logger');
const databaseError = (res,error,req,fallbackCode='DATABASE_ERROR') => {
  logException(error,req); // existing logger keeps codes only, never SQL/message/stack
  if (error.code === 'ER_DUP_ENTRY') return errorResponse(res,409,'RESOURCE_CONFLICT','The resource conflicts with existing data.');
  if (['ER_NO_REFERENCED_ROW_2','ER_CHECK_CONSTRAINT_VIOLATED','ER_BAD_NULL_ERROR'].includes(error.code)) {
    return errorResponse(res,422,'INVALID_REFERENCE','The request contains an invalid reference or value.');
  }
  return errorResponse(res,500,fallbackCode,'The database request could not be completed.');
};
module.exports = databaseError;
