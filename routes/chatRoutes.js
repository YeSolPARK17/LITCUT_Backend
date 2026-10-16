const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorizeUser } = require('../middleware/authorizeUser');
const { AuthError } = require('../utils/authError');
const errorResponse = require('../utils/errorResponse');
const { createChatService } = require('../services/chatService');
const createChatRouter = ({authenticate:auth=authenticate,service}={}) => {
  const router=express.Router();let instance=service;
  router.post('/',auth,authorizeUser,async(req,res,next)=>{
    try{instance ||= createChatService();res.json(await instance.chat(req.user.id,req.body));}
    catch(error){next(error);}
  });
  router.use((error,req,res,next)=>{
    if(error instanceof AuthError)return errorResponse(res,error.status,error.code,error.code);
    // Provider/DB error messages may contain secrets; never log or serialize them.
    return errorResponse(res,500,'CHAT_INTERNAL_ERROR','Chat request failed.');
  });
  return router;
};
module.exports=createChatRouter();
module.exports.createChatRouter=createChatRouter;
