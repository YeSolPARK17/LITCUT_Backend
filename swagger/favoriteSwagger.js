const parameters=[
  {name:'contentType',in:'path',required:true,schema:{type:'string',enum:['MOVIE','DRAMA']}},
  {name:'tmdbId',in:'path',required:true,schema:{type:'integer',minimum:1}},
];
const dbId={oneOf:[{type:'integer',minimum:1},{type:'string',pattern:'^[1-9][0-9]*$'}],description:'내부 DB ID. TMDB ID와 구분하며 앱 모델에서 정밀도를 잃지 않게 보존합니다.'};
const favoriteList={type:'object',required:['success','contents'],properties:{success:{type:'boolean'},contents:{type:'array',items:{type:'object',required:['contentId','tmdbId','contentType','title','posterUrl'],properties:{contentId:dbId,tmdbId:{oneOf:[{type:'integer'},{type:'string'}],description:'TMDB 원본 ID'},contentType:{type:'string',enum:['MOVIE','DRAMA']},title:{type:'string'},posterUrl:{type:'string',nullable:true}}}}}};
const responses={200:{description:'확인된 즐겨찾기 상태. contentId는 내부 DB ID이며 미등록 콘텐츠는 null입니다.'},400:{description:'콘텐츠 식별자 또는 요청 본문 오류'},401:{description:'JWT 인증 필요'},404:{description:'사용할 수 없는 콘텐츠'},500:{description:'DB 처리 실패'},502:{description:'TMDB 콘텐츠 검증 실패'}};
module.exports={
  '/api/favorites':{get:{tags:['즐겨찾기'],summary:'내 즐겨찾기 목록 조회',description:'JWT 사용자 본인의 삭제되지 않은 즐겨찾기 콘텐츠입니다. 응답은 success와 contents이며 비어 있으면 contents는 []입니다. 페이지 나누기를 지원하지 않습니다.',responses:{200:{description:'내 즐겨찾기 콘텐츠 목록 조회 성공',content:{'application/json':{schema:favoriteList}}},401:{description:'JWT 인증 필요'},500:{description:'DB 처리 실패(DATABASE_ERROR)'}}}},
  '/api/contents/tmdb/{contentType}/{tmdbId}/user-state':{
    get:{tags:['즐겨찾기'],summary:'콘텐츠 등록 없이 TMDB 식별자로 내 즐겨찾기 상태 조회',parameters,responses},
    put:{tags:['즐겨찾기'],summary:'검증된 TMDB 콘텐츠 등록 및 즐겨찾기 상태 저장(하나의 트랜잭션)',parameters,responses,requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['isFavorite'],properties:{isFavorite:{type:'boolean'}}}}}}},
  },
};
