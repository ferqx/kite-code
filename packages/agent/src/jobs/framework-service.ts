// These adapters run only inside the isolated Node guest. The host owns the
// listening socket. Never evaluate project code or load its plugins in Service.
export function frameworkHandler(kind: string, prefix: string) {
  if (kind === 'vite')
    return `
 const ready=import('vite').then(({createServer})=>createServer({
   root:process.cwd(),base:${JSON.stringify(prefix)},configFile:false,envFile:false,logLevel:'silent',
   server:{host:'127.0.0.1',ws:false,middlewareMode:true,hmr:false,watch:null,fs:{strict:true,allow:[process.cwd()]}},
   optimizeDeps:{noDiscovery:true,include:[]},esbuild:false
 }));
 module.exports=async(req,res)=>{
   try{
   const server=await ready;
   req.url=${JSON.stringify(prefix)}+req.url.slice(1);
   server.middlewares(req,res,err=>{res.statusCode=err?500:404;res.end('vite_route_unavailable')});
   }catch(error){console.error(error);res.statusCode=500;res.end('vite_handler_failed')}
 };
 `;
  if (kind !== 'next dev') throw Error('project_service_invalid');
  return `
 const {renderToHTML}=require('next/dist/server/render');
 const App=require('next/app').default;
 const Document=require('next/document').default;
 const path=require('node:path');
 module.exports=async(req,res)=>{
 try{
 const url=new URL(req.url,'http://localhost');
 const route=url.pathname;
 if(!/^\\/(?:[a-zA-Z0-9_-]+\\/)*[a-zA-Z0-9_-]*$/.test(route)){res.statusCode=404;return res.end()}
 const file='./pages'+(route==='/'?'/index':route)+'.js';
 if(!require('node:fs').existsSync(file)){res.statusCode=404;return res.end()}
 const page=await import(require('node:url').pathToFileURL(path.resolve(file)).href);
 const Component=page.default?.default||page.default;
 const result=await renderToHTML(req,res,route,Object.fromEntries(url.searchParams),{
  App,Document,Component,ComponentMod:page,dev:true,experimental:{},buildManifest:{pages:{'/_app':[],[route]:[]},devFiles:[],polyfillFiles:[],lowPriorityFiles:[],rootMainFiles:[],ampDevFiles:[]},reactLoadableManifest:{},pageConfig:{unstable_runtimeJS:false},getServerSideProps:page.getServerSideProps,
  resolvedUrl:req.url,resolvedAsPath:req.url,assetPrefix:'',basePath:'',canonicalBase:'',runtimeConfig:{},nextConfigOutput:undefined
 },{buildId:'development',deploymentId:''},{isFallback:false,isDraftMode:false});
 res.setHeader('Content-Type','text/html');res.end(await result.toUnchunkedString(true));
 }catch(error){console.error(error);res.statusCode=500;res.end('next_handler_failed')}
 };
 `;
}
