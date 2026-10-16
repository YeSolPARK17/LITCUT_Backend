const privatePath = (path) => path === '/home' || path === '/favorites' || path === '/records/contents' ||
  /^\/contents\/tmdb\/\{contentType\}\/\{tmdbId\}\/user-state$/.test(path) ||
  /^\/contents\/\{contentId\}\/(records|watch-status|user-state|scene-records|overall-reviews|episode-records)$/.test(path) ||
  /^\/(scene-records|overall-reviews|episode-records)\//.test(path) || path.endsWith('/me');

const removeIdentityInput = (schema) => {
  if (!schema || typeof schema !== 'object') return;
  if (schema.properties) delete schema.properties.userId;
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((key) => key !== 'userId');
  for (const value of Object.values(schema)) {
    if (Array.isArray(value)) value.forEach(removeIdentityInput);
    else if (value && typeof value === 'object') removeIdentityInput(value);
  }
};

module.exports = (spec) => {
  spec.components ||= {};
  spec.components.securitySchemes ||= {};
  spec.components.securitySchemes.bearerAuth = {type:'http',scheme:'bearer',bearerFormat:'JWT'};
  if (spec.components.parameters) delete spec.components.parameters.userId;
  for (const body of Object.values(spec.components.requestBodies || {})) removeIdentityInput(body);
  for (const [path, item] of Object.entries(spec.paths)) {
    const route = path.replace(/^\/api(?=\/)/,'');
    for (const [method, operation] of Object.entries(item)) {
      if (!['get','post','put','patch','delete'].includes(method)) continue;
      operation.parameters = (operation.parameters || []).filter((p) => p.name !== 'userId' && !p.$ref?.endsWith('/userId'));
      removeIdentityInput(operation.requestBody);
      if (route.startsWith('/auth')) continue;
      const admin = route === '/contents' && method === 'post';
      const personal = privatePath(route);
      const owner = personal && route !== '/records/contents' && method !== 'post' && /records|reviews|\/me$/.test(route);
      operation['x-access-policy'] = admin ? 'ADMIN_ONLY' : personal ? (owner ? 'OWNER_ONLY' : 'AUTH_REQUIRED') : 'PUBLIC';
      operation.security = personal || admin ? [{bearerAuth:[]}] : [];
      if (personal || admin) {
        operation.description = admin ? 'Disabled: no administrator role exists. Authenticated requests receive 403.' : 'Uses the authenticated user only. Legacy userId is unnecessary; a mismatched value receives 403. Foreign and missing records both receive 404.';
        operation.responses ||= {};
        operation.responses['401'] = {description:'Access token missing, invalid, revoked or expired'};
        operation.responses['403'] = {description:admin ? 'Administrator access disabled' : 'Requested user identity differs from authenticated user'};
        operation.responses['404'] ||= {description:'Resource not found or not owned by the authenticated user'};
      }
      if (route.endsWith('/detail')) {
        operation.description = 'Public content metadata only. myRecord and userState are always null for compatibility. Use the authenticated /me endpoint or personal record/state endpoints.';
        const schema = operation.responses?.['200']?.content?.['application/json']?.schema;
        if (schema?.properties?.myRecord) schema.properties.myRecord.description = 'Always null on public metadata endpoint';
      }
    }
  }
  for (const [resource,id] of [['scene-records','sceneRecordId'],['overall-reviews','overallReviewId'],['episode-records','episodeRecordId']]) {
    const path = `/api/${resource}/{${id}}`;
    spec.paths[path] ||= {};
    spec.paths[path].get = {tags:['Records'],summary:'Get own record',security:[{bearerAuth:[]}],'x-access-policy':'OWNER_ONLY',parameters:[{name:id,in:'path',required:true,schema:{type:'integer',minimum:1}}],responses:{'200':{description:'Own record'},'401':{description:'Authentication required'},'404':{description:'Record not found or not owned'}}};
  }
  spec.paths['/api/contents/{contentType}/{contentId}/me'] = {get:{tags:['Records'],summary:'Get own records and state separately from public metadata',security:[{bearerAuth:[]}],'x-access-policy':'OWNER_ONLY',parameters:[{name:'contentType',in:'path',required:true,schema:{type:'string',enum:['MOVIE','DRAMA']}},{name:'contentId',in:'path',required:true,schema:{type:'integer',minimum:1}}],responses:{'200':{description:'contentId, myRecord and userState for authenticated user'},'401':{description:'Authentication required'},'404':{description:'Content not found'}}}};
  spec.paths['/api/contents/{contentId}/user-state'] = Object.fromEntries(['get','put'].map(method => [method,{
    tags:['Records'],summary:method === 'get' ? 'Get own favorite/watch state' : 'Update own favorite/watch state',security:[{bearerAuth:[]}],'x-access-policy':'AUTH_REQUIRED',
    parameters:[{name:'contentId',in:'path',required:true,schema:{type:'integer',minimum:1}}],
    ...(method === 'put' ? {requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{isFavorite:{type:'boolean'}},required:['isFavorite']}}}}} : {}),
    responses:{'200':{description:'Authenticated user state'},'400':{description:'Invalid request'},'401':{description:'Authentication required'},'403':{description:'Legacy userId mismatch'},'422':{description:'Invalid content reference'},'500':{description:'Generic database error'}},
  }]));
  return require('./archiveSwagger')(spec);
};
