// These adapters run only inside the isolated Node guest. The host owns the
// listening socket. Never evaluate project code or load its plugins in Service.
const transform = String.raw`
 const phase=phase=>writeFrame(JSON.stringify({phase})+'\n');
 phase('boot');
 // On Windows, resolve by opening the requested object through libuv.
 // Walking its drive ancestors requires unrelated metadata permissions.
 if(process.platform==='win32'){
   const fs=require('node:fs'),path=require('node:path');
   const root=process.cwd();
   const native=fs.realpathSync.native;
   // GetFinalPathNameByHandle can require access to ancestors outside the
   // container. Recover only for existing components under our own view.
   // The kernel still checks each subsequent open using the AppContainer SID.
   function realpath(file,opts){
     try{return native(file,opts)}catch(error){
       if(!['EPERM','EACCES'].includes(error.code)||typeof file!=='string')throw error;
       const absolute=path.resolve(file),rel=path.relative(root,absolute);
       if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||rel.includes(':'))throw error;
       let current=root;
       for(const component of rel?rel.split(path.sep):[]){
         if(!component||component.endsWith('.')||component.endsWith(' '))throw error;
         current=path.join(current,component);
         if(fs.lstatSync(current).isSymbolicLink())throw error;
       }
       const encoding=typeof opts==='string'?opts:opts?.encoding;
       if(encoding==='buffer')return Buffer.from(current);
       if(encoding&&encoding!=='utf8'&&encoding!=='utf-8')throw error;
       return current;
     }
   }
   fs.realpathSync=Object.assign(realpath,{native:realpath});
   function asyncRealpath(file,opts,callback){
     if(typeof opts==='function'){callback=opts;opts=undefined}
     queueMicrotask(()=>{
       let result;
       try{result=realpath(file,opts)}catch(error){callback(error);return}
       callback(null,result);
     });
   }
   fs.realpath=Object.assign(asyncRealpath,{native:asyncRealpath});
   fs.promises.realpath=async(file,opts)=>realpath(file,opts);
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
 const overlay=new Map();
 const normalized=p=>require('node:path').resolve(p).split(require('node:path').sep).join('/');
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
// Compile browser CommonJS entries in the same offline Vite process. Rollup
// emits shared chunks so the browser sees a single React instance.
const browserDependencies = String.raw`
let compiled;
async function compileDependencies(){
const {build}=await import('vite');
const input={};
for(const spec of ['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime']){
 let path;try{path=normalized(require.resolve(spec))}catch{continue}
 if(!path.startsWith(normalized(process.cwd())+'/node_modules/'))continue;
 const name=path.slice(normalized(process.cwd()).length+1);
 if(!name.endsWith('.js'))continue;
 input[name.slice(0,-3)]='virtual:kite:'+spec;
}
const result=await build({resolve:{preserveSymlinks:true},configFile:false,mode:'development',envFile:false,logLevel:'silent',publicDir:false,esbuild:false,
  build:{write:false,modulePreload:false,reportCompressedSize:false,minify:false,target:'esnext',rollupOptions:{input,preserveEntrySignatures:'strict',output:{entryFileNames:'[name].js',chunkFileNames:'node_modules/.kite-vite/[hash].js'}}},
  plugins:[{name:'kite-deps',enforce:'pre',
    resolveId(id){if(id.startsWith('virtual:kite:'))return '\0'+id},
    load(id){
      if(!id.startsWith('\0virtual:kite:'))return;
      const name=id.slice('\0virtual:kite:'.length);
      const names=Object.keys(require(name)).filter(n=>/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(n)&&n!=='default');
      return 'import pkg from '+JSON.stringify(name)+';export default pkg;'+names.map(n=>'export const '+n+'=pkg.'+n+';').join('');
    },
    transform(code,id){if(id.includes('/node_modules/'))return code.replaceAll('process.env.NODE_ENV','"development"')}
  }]
});
return new Map(result.output.filter(o=>o.type==='chunk').map(o=>['/'+o.fileName,o.code]));
}
`;
export function frameworkHandler(kind: string, prefix: string, port: number) {
  if (kind === 'vite')
    return `
 ${transform}
 ${browserDependencies}
 const {createServer}=await import('vite');
 phase('vite');
 const server=await createServer({
   root:process.cwd(),base:${JSON.stringify(prefix)},configLoader:'native',envFile:false,resolve:{preserveSymlinks:true},logLevel:'silent',
   server:{host:'127.0.0.1',ws:false,middlewareMode:true,hmr:{clientPort:${port}},watch:null,fs:{strict:true,allow:[process.cwd()]}},
   plugins:[{name:'kite-typescript',enforce:'pre',configResolved(){phase('config')},configureServer(){phase('middleware')},load(id){return overlay.get(normalized(id.split('?')[0]))??null},transform(code,id){
     const path=id.split('?')[0];
     if(['.ts','.tsx','.jsx'].some(ext=>path.endsWith(ext))&&!path.includes('/node_modules/'))return {code:transpile(code,path,false),map:null};
   }}],
   optimizeDeps:{noDiscovery:true,include:[]},esbuild:false
 });
 if(server.config.base!==${JSON.stringify(prefix)}||server.config.server.proxy||server.config.server.ws!==false||!server.config.server.middlewareMode||!server.config.server.fs.strict)throw Error('project_config_unsupported');
 module.exports=async(req,res)=>{
   try{
   const path=req.url.split('?')[0];
   if(['/node_modules/react/index.js','/node_modules/react-dom/index.js','/node_modules/react-dom/client.js','/node_modules/react/jsx-runtime.js','/node_modules/react/jsx-dev-runtime.js'].includes(path)||path.startsWith('/node_modules/.kite-vite/')){
     const code=(await (compiled??=compileDependencies())).get(path);
     if(code){
       res.setHeader('Content-Type','text/javascript');
       return res.end(code);
     }
   }
   // Serve the transformed client without an inline copy of its source map.
   if(req.url==='/@vite/client'||req.url==='/@vite/env'){
     const transformed=await server.transformRequest(req.url);
     if(!transformed)throw Error('client_unavailable');
     res.setHeader('Content-Type','text/javascript');
     return res.end(transformed.code);
   }
   req.url=${JSON.stringify(prefix)}+req.url.slice(1);
   server.middlewares(req,res,err=>{res.statusCode=err?500:404;res.end('vite_route_unavailable')});
   }catch(error){console.error(error);res.statusCode=500;res.end('vite_handler_failed')}
 };
 module.exports.kiteToken=server.config.webSocketToken;
 module.exports.kiteUpdate=async changes=>{
   const env=server.environments.client;
   const messages=[];
   const send=env.hot.send;
   env.hot.send=payload=>messages.push(payload);
   try{
     for(const [name,text] of changes)overlay.set(normalized(name),text);
     for(const [name] of changes){
       const mods=env.moduleGraph.getModulesByFile(normalized(name));
       if(!mods?.size)continue;
       for(const mod of mods)await env.reloadModule(mod);
     }
     return messages;
   }finally{env.hot.send=send}
 };
 `;
  if (kind === 'next-app')
    return `
 ${transform}
 process.env.NEXT_TELEMETRY_DISABLED='1';
 process.env.WATCHPACK_POLLING='true';
 process.env.CI='1';
 // Next's TypeScript bootstrap may rewrite these two generated files.
 // Retain read-only inputs and direct only the generated copies into .next.
 const fsp=require('node:fs/promises');
 const path=require('node:path');
 const originalWrite=fsp.writeFile.bind(fsp);
 fsp.writeFile=(file,...args)=>{
   if(typeof file==='string'&&['tsconfig.json','next-env.d.ts'].some(name=>path.resolve(file)===path.resolve(name))){
     file=path.resolve('.next','kite-'+path.basename(file));
   }
   return originalWrite(file,...args);
 };
 require('node:module').syncBuiltinESMExports();
 const compilers=new Set();
 let hash='',failed=false;
 globalThis.__kiteSource=name=>overlay.get(normalized(name));
 globalThis.__kiteCompiler=(compiler,isServer)=>{
   compilers.add(compiler);
   compiler.hooks.done.tap('KiteRefresh',stats=>{
     if(stats.hasErrors())failed=true;
     if(!isServer)hash=stats.hash;
   });
 };
 const app=require('next')({dev:true,dir:process.cwd(),hostname:'127.0.0.1',port:${port}});
 await app.prepare();
 phase('next');
 const handler=app.getRequestHandler();
 module.exports=(req,res)=>{
   req.url=${JSON.stringify(prefix.slice(0, -1))}+(req.url==='/'?'':req.url);
   return handler(req,res);
 };
 module.exports.kiteUpdate=async changes=>{
   const before=hash;
   failed=false;
   for(const [name,text] of changes)overlay.set(normalized(name),text);
   await Promise.all([...compilers].filter(c=>c.watching).map(c=>new Promise((resolve,reject)=>{
     c.watching.invalidate(error=>error?reject(error):resolve());
   })));
   return !failed&&hash&&hash!==before?[{action:'built',hash}]:[{action:'reloadPage'}];
 };
 `;
  if (kind !== 'next dev') throw Error('project_service_invalid');
  return `
 ${transform}
 for(const ext of ['.ts','.tsx','.jsx']){
   require.extensions[ext]=(mod,filename)=>mod._compile(transpile(overlay.get(normalized(filename))??require('node:fs').readFileSync(filename,'utf8'),filename,true),filename);
 }
 const {renderToHTML}=require('next/dist/server/render');
 phase('next');
 const App=require('next/app').default;
 const Document=require('next/document').default;
 const path=require('node:path');
 const pagesRoot=typeof kiteRoot==='string'?kiteRoot:process.cwd();
 const originalJS=require.extensions['.js'];
 require.extensions['.js']=(mod,filename)=>{
   const code=overlay.get(normalized(filename));
   if(code===undefined)return originalJS(mod,filename);
   return mod._compile(transpile(code,filename,true),filename);
 };
 const token=require('node:crypto').randomBytes(16).toString('hex');
 const live='<script>(()=>{const socket=new WebSocket("ws://"+location.host+"${prefix}?token='+token+'","kite-pages");socket.onmessage=event=>{if(JSON.parse(event.data).type==="full-reload")location.reload()}})()</script>';
 module.exports=async(req,res)=>{
 try{
 const url=new URL(req.url,'http://localhost');
 const route=url.pathname;
 if(!/^\\/(?:[a-zA-Z0-9_-]+\\/)*[a-zA-Z0-9_-]*$/.test(route)){res.statusCode=404;return res.end()}
 const stem=(route==='/'?'/index':route);
 const file=['./pages','./src/pages'].flatMap(root=>['.js','.tsx','.jsx','.ts'].flatMap(ext=>[root+stem+ext,root+stem+'/index'+ext])).find(f=>require('node:fs').existsSync(f));
 if(!file){res.statusCode=404;return res.end()}
 const page=file.endsWith('.js')&&!overlay.size?await import(require('node:url').pathToFileURL(path.resolve(pagesRoot,file)).href):require(path.resolve(pagesRoot,file));
 const Component=page.default?.default||page.default||page;
 const result=await renderToHTML(req,res,route,Object.fromEntries(url.searchParams),{
  App,Document,Component,ComponentMod:page,dev:true,experimental:{},buildManifest:{pages:{'/_app':[],[route]:[]},devFiles:[],polyfillFiles:[],lowPriorityFiles:[],rootMainFiles:[],ampDevFiles:[]},reactLoadableManifest:{},pageConfig:{unstable_runtimeJS:false},getServerSideProps:page.getServerSideProps,
  resolvedUrl:req.url,resolvedAsPath:req.url,assetPrefix:'',basePath:'',canonicalBase:'',runtimeConfig:{},nextConfigOutput:undefined
 },{buildId:'development',deploymentId:''},{isFallback:false,isDraftMode:false});
 res.setHeader('Content-Type','text/html');res.end((await result.toUnchunkedString(true)).replace('</body>',live+'</body>'));
 }catch(error){console.error(error);res.statusCode=500;res.end('next_handler_failed')}
 };
 module.exports.kiteToken=token;
 module.exports.kiteUpdate=async changes=>{
   for(const [name,text] of changes)overlay.set(normalized(path.resolve(pagesRoot,name)),text);
   for(const key of Object.keys(require.cache)){
     const rel=path.relative(pagesRoot,key);
     if(!rel.startsWith('..')&&!rel.split(path.sep).includes('node_modules'))delete require.cache[key];
   }
   return [{type:'full-reload'}];
 };
 `;
}

// Webpack sees the new source through a loader inside the isolated process.
// Do not grant write access to a source file to trigger a watcher.
export function nextCompilerInputs(files: Map<string, Uint8Array>, prefix: string) {
  const loader = 'kite-development-loader.cjs';
  const configs = [...files.keys()].filter((p) => /^next[.]config[.]/u.test(p));
  if (files.has(loader) || configs.length > 1) throw Error('project_config_unsupported');
  let configImport = 'const projectConfig={};';
  const config = configs[0];
  if (config) {
    if (!/^next[.]config[.](?:mjs|js)$/u.test(config)) throw Error('project_config_unsupported');
    const name = 'kite-original-' + config;
    if (files.has(name)) throw Error('project_config_unsupported');
    files.set(name, files.get(config)!);
    files.delete(config);
    configImport = "import projectConfig from './" + name + "';";
  }
  if (
    !files.has('tsconfig.json') &&
    [...files.keys()].some((p) => !p.startsWith('node_modules/') && /[.]tsx?$/u.test(p))
  ) {
    files.set('tsconfig.json', Buffer.from('{"compilerOptions":{"jsx":"preserve","noEmit":true}}'));
  }
  files.set(
    loader,
    Buffer.from(`
    module.exports=function(source){
      this.cacheable(false);
      return globalThis.__kiteSource(this.resourcePath)??source;
    }
  `),
  );
  files.set(
    'next.config.mjs',
    Buffer.from(`
    import {resolve} from 'node:path';
    ${configImport}
    export default async (phase,defaults)=>{
      const settings=await (typeof projectConfig==='function'?projectConfig(phase,defaults):projectConfig);
      if(!settings||settings.basePath||settings.assetPrefix||(settings.distDir&&settings.distDir!=='.next')||settings.output==='export')throw Error('project_config_unsupported');
      return {...settings,
      basePath:${JSON.stringify(prefix.slice(0, -1))},devIndicators:false,compress:false,
      webpack(config,options){
        if(settings.webpack)config=settings.webpack(config,options);
        const {isServer}=options;
        // Links have already been expanded into an immutable project tree.
        // Never walk drive ancestors to resolve aliases in an AppContainer.
        if(process.platform==='win32'){
          config.resolve.symlinks=false;
          config.resolveLoader.symlinks=false;
          config.cache={type:'memory'};
        }
        config.module.rules.unshift({test:/[.][jt]sx?$/,exclude:/node_modules/,enforce:'pre',loader:resolve('${loader}')});
        config.plugins.push({apply(compiler){globalThis.__kiteCompiler(compiler,isServer)}});
        return config;
      }};
    };
  `),
  );
}
