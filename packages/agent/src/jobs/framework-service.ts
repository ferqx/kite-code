// These adapters run only inside the isolated Node guest. The host owns the
// listening socket. Never evaluate project code or load its plugins in Service.
const transform = String.raw`
 const phase=phase=>process.stdout.write(JSON.stringify({phase})+'\n');
 phase('boot');
 // On Windows, resolve by opening the requested object through libuv.
 // Walking its drive ancestors requires unrelated metadata permissions.
 if(process.platform==='win32'){
   const fs=require('node:fs');
   for(const op of ['realpathSync','realpath']){
     const native=fs[op].native;
     fs[op]=Object.assign((...args)=>native(...args),{native});
   }
   // Framework probes for the toolchain and mapped drives cannot spawn
   // children in the one-process Job. Fail them before opening IPC pipes.
   const cp=require('node:child_process');
   cp.spawnSync=cp.execSync=cp.execFileSync=()=>{throw Object.assign(Error('project_child_unavailable'),{code:'EPERM'})};
   cp.exec=(cmd,...args)=>{
     const callback=args.at(-1);
     if(typeof callback==='function')queueMicrotask(()=>callback(Object.assign(Error('project_child_unavailable'),{code:'EPERM'})));
   };
   require('node:module').syncBuiltinESMExports();
 }
 const transpile=(source,fileName,commonJS)=>{
   const ts=require('typescript');
   const result=ts.transpileModule(source,{fileName,reportDiagnostics:true,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:commonJS?ts.ModuleKind.CommonJS:ts.ModuleKind.ESNext,
    jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true,sourceMap:false,inlineSourceMap:false
   }});
   if(result.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error))throw Error("project_compile_failed");
   return result.outputText;
 };
`;
export function frameworkHandler(kind: string, prefix: string) {
  if (kind === 'vite')
    return `
 ${transform}
 const {createServer}=await import('vite');
 phase('vite');
 const server=await createServer({
   root:process.cwd(),base:${JSON.stringify(prefix)},configFile:false,envFile:false,resolve:{preserveSymlinks:true},logLevel:'silent',
   server:{host:'127.0.0.1',ws:false,middlewareMode:true,hmr:false,watch:null,fs:{strict:true,allow:[process.cwd()]}},
   plugins:[{name:'kite-typescript',enforce:'pre',configResolved(){phase('config')},configureServer(){phase('middleware')},transform(code,id){
     const path=id.split('?')[0];
     if(path.endsWith('.ts')&&!path.includes('/node_modules/'))return {code:transpile(code,path,false),map:null};
   }}],
   optimizeDeps:{noDiscovery:true,include:[]},esbuild:false
 });
 module.exports=async(req,res)=>{
   try{
   req.url=${JSON.stringify(prefix)}+req.url.slice(1);
   server.middlewares(req,res,err=>{res.statusCode=err?500:404;res.end('vite_route_unavailable')});
   }catch(error){console.error(error);res.statusCode=500;res.end('vite_handler_failed')}
 };
 `;
  if (kind !== 'next dev') throw Error('project_service_invalid');
  return `
 ${transform}
 for(const ext of ['.ts','.tsx','.jsx']){
   require.extensions[ext]=(mod,filename)=>mod._compile(transpile(require('node:fs').readFileSync(filename,'utf8'),filename,true),filename);
 }
 const {renderToHTML}=require('next/dist/server/render');
 phase('next');
 const App=require('next/app').default;
 const Document=require('next/document').default;
 const path=require('node:path');
 module.exports=async(req,res)=>{
 try{
 const url=new URL(req.url,'http://localhost');
 const route=url.pathname;
 if(!/^\\/(?:[a-zA-Z0-9_-]+\\/)*[a-zA-Z0-9_-]*$/.test(route)){res.statusCode=404;return res.end()}
 const stem=(route==='/'?'/index':route);
 const file=['./pages','./src/pages'].flatMap(root=>['.js','.tsx','.jsx','.ts'].flatMap(ext=>[root+stem+ext,root+stem+'/index'+ext])).find(f=>require('node:fs').existsSync(f));
 if(!file){res.statusCode=404;return res.end()}
 const page=file.endsWith('.js')?await import(require('node:url').pathToFileURL(path.resolve(file)).href):require(path.resolve(file));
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
