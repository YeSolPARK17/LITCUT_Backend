const parameters=[
  {name:'contentType',in:'path',required:true,schema:{type:'string',enum:['MOVIE','DRAMA']}},
  {name:'tmdbId',in:'path',required:true,schema:{type:'integer',minimum:1}},
];
const responses={200:{description:'Confirmed favorite state; contentId is the local DB ID or null if absent'},400:{description:'Invalid identity or body'},401:{description:'Authentication required'},404:{description:'Content unavailable'},500:{description:'Database operation failed'},502:{description:'TMDB verification failed'}};
module.exports={
  '/api/favorites':{get:{tags:['Favorites'],summary:'List the authenticated user favorites',responses:{200:{description:'Favorite contents for the authenticated user'},401:{description:'Authentication required'}}}},
  '/api/contents/tmdb/{contentType}/{tmdbId}/user-state':{
    get:{tags:['Favorites'],summary:'Read favorite by explicit TMDB identity without registering content',parameters,responses},
    put:{tags:['Favorites'],summary:'Register missing verified TMDB content and save favorite atomically',parameters,responses,requestBody:{required:true,content:{'application/json':{schema:{type:'object',required:['isFavorite'],properties:{isFavorite:{type:'boolean'}}}}}}},
  },
};
