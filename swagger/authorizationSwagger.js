const privatePath = (path) => path === '/home' || path === '/favorites' || path === '/records/contents' ||
  /^\/contents\/tmdb\/\{contentType\}\/\{tmdbId\}\/user-state$/.test(path) ||
  /^\/contents\/\{contentId\}\/(records|watch-status|archive-status|user-state|scene-records|overall-reviews|episode-records)$/.test(path) ||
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
        operation.description = admin ? '현재 관리자 역할이 없어 사용할 수 없습니다. 인증된 요청에도 403을 반환합니다.' : 'JWT로 인증된 사용자만 대상으로 합니다. 기존 userId 파라미터는 보내지 않아도 되며, 토큰 사용자와 다르면 403을 반환합니다. 다른 사용자의 기록과 존재하지 않는 기록은 모두 404를 반환합니다.';
        operation.responses ||= {};
        operation.responses['401'] = {description:'Access Token이 없거나 유효하지 않음·해지됨·만료됨'};
        operation.responses['403'] = {description:admin ? '관리자 접근 비활성화' : '요청한 사용자 ID가 JWT 인증 사용자와 다름'};
        operation.responses['404'] ||= {description:'리소스가 없거나 본인 소유가 아님'};
      }
      if (route.endsWith('/detail')) {
        operation.description = '공개 콘텐츠 정보만 반환합니다. 호환성을 위해 myRecord와 userState는 항상 null입니다. 개인 정보는 JWT 인증이 필요한 /me 또는 개인 기록·상태 API로 조회합니다.';
        const schema = operation.responses?.['200']?.content?.['application/json']?.schema;
        if (schema?.properties?.myRecord) schema.properties.myRecord.description = '공개 콘텐츠 정보 API에서는 항상 null입니다.';
      }
    }
  }
  for (const [resource,id] of [['scene-records','sceneRecordId'],['overall-reviews','overallReviewId'],['episode-records','episodeRecordId']]) {
    const path = `/api/${resource}/{${id}}`;
    spec.paths[path] ||= {};
    spec.paths[path].get = {tags:['감상 기록'],summary:'내 감상 기록 조회',security:[{bearerAuth:[]}],'x-access-policy':'OWNER_ONLY',parameters:[{name:id,in:'path',required:true,schema:{type:'integer',minimum:1}}],responses:{'200':{description:'내 감상 기록 조회 성공'},'401':{description:'JWT 인증 필요'},'404':{description:'기록이 없거나 본인 소유가 아님'}}};
  }
  spec.paths['/api/contents/{contentType}/{contentId}/me'] = {get:{tags:['감상 기록'],summary:'공개 콘텐츠 정보와 별도로 내 기록 및 상태 조회',security:[{bearerAuth:[]}],'x-access-policy':'OWNER_ONLY',parameters:[{name:'contentType',in:'path',required:true,schema:{type:'string',enum:['MOVIE','DRAMA']}},{name:'contentId',in:'path',required:true,schema:{type:'integer',minimum:1}}],responses:{'200':{description:'JWT 인증 사용자의 contentId, myRecord, userState 반환 성공'},'401':{description:'JWT 인증 필요'},'404':{description:'콘텐츠 없음'}}}};
  spec.paths['/api/contents/{contentId}/user-state'] = Object.fromEntries(['get','put'].map(method => [method,{
    tags:['감상 기록'],summary:method === 'get' ? '내 즐겨찾기·시청 상태 조회' : '내 즐겨찾기·시청 상태 수정',security:[{bearerAuth:[]}],'x-access-policy':'AUTH_REQUIRED',
    parameters:[{name:'contentId',in:'path',required:true,schema:{type:'integer',minimum:1}}],
    ...(method === 'put' ? {requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{isFavorite:{type:'boolean'}},required:['isFavorite']}}}}} : {}),
    responses:{'200':{description:'내 콘텐츠 상태 조회·저장 성공'},'400':{description:'잘못된 요청'},'401':{description:'JWT 인증 필요'},'403':{description:'기존 userId가 JWT 인증 사용자와 다름'},'422':{description:'유효하지 않은 콘텐츠 참조'},'500':{description:'DB 처리 오류'}},
  }]));
  return require('./archiveSwagger')(spec);
};
