import { type getTarget, managedResponse } from './managed-access';

export interface ScriptNetwork {
  entry: string;
  urls: string[];
  targets: ReturnType<typeof getTarget>[];
}

// This is the authority boundary. Even a guest that writes its own frames
// can only consume each pre-authorized request once, with no request data.
export function scriptBroker(plan: ScriptNetwork, signal: AbortSignal) {
  const available = new Set(plan.targets.keys());
  let data = '',
    offset = 0,
    budget = 524288;
  return async (index: unknown) => {
    signal.throwIfAborted();
    if (index === 'continue') {
      if (offset >= data.length) throw Error('network_frame_denied');
    } else {
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        offset < data.length ||
        !available.delete(index)
      )
        throw Error('network_target_denied');
      const reply = await managedResponse(plan.targets[index]!, signal);
      signal.throwIfAborted();
      budget -= Buffer.byteLength(reply.text);
      if (budget < 0) throw Error('network_budget_exceeded');
      data = Buffer.from(JSON.stringify(reply)).toString(
        plan.entry.endsWith('.py') ? 'hex' : 'base64',
      );
      offset = 0;
    }
    const part = data.slice(offset, offset + 2800);
    offset += part.length;
    return { part, final: offset === data.length };
  };
}

// Executed inside the network-disabled interpreter. Keep stdin referenced
// only while a response is outstanding so Node can drain ordinary timers.
export function networkGuest(plan: ScriptNetwork) {
  return `
 const urls=${JSON.stringify(plan.urls)};
 const entry=${JSON.stringify(plan.entry)};
 const write=process.stdout.write.bind(process.stdout);
 const send=value=>write(JSON.stringify(value)+'\\n');
 const inputs=urls.map(url=>new URL(url).href);
 const used=new Set();
 let queue=Promise.resolve(),output='',active=0;
 process.stdout.write=(bytes,encoding,callback)=>{
   output+=Buffer.isBuffer(bytes)?bytes.toString():String(bytes);
   if(Buffer.byteLength(output)>65536)throw Error('script_output_limit');
   if(typeof encoding==='function')callback=encoding;
   if(callback)queueMicrotask(callback);
   return true;
 };
 const next=fetch=>new Promise(resolve=>{
   lines.once('line',line=>resolve(JSON.parse(line)));
   send({fetch});
 });
 globalThis.fetch=async (url,options={})=>{
   const denied=()=>{throw Error('network_target_denied')};
   if(typeof url!=='string'&&!(url instanceof URL))denied();
   if(Object.keys(options).some(key=>!['method','signal'].includes(key))||(options.method??'GET')!=='GET')denied();
   options.signal?.throwIfAborted();
   const index=inputs.indexOf(new URL(url).href);
   if(index<0||used.has(index))denied();
   used.add(index);
   active++;
   process.stdin.ref();
   const job=queue.then(async()=>{
     options.signal?.throwIfAborted();
     let frame=await next(index),raw=frame.part;
     while(!frame.final){frame=await next('continue');raw+=frame.part}
     options.signal?.throwIfAborted();
     const reply=JSON.parse(Buffer.from(raw,'base64').toString());
     return new Response([204,205].includes(reply.status)?null:reply.text,{status:reply.status,headers:{'Content-Type':reply.type}});
   });
   queue=job.catch(()=>{});
   try{return await job}finally{if(!--active)process.stdin.unref()}
 };
 lines.once('line',async line=>{
   const {id}=JSON.parse(line);
   process.argv=[process.execPath,require('node:path').resolve(entry),...urls];
   try{await import('./'+entry)}
   catch{process.exitCode=1}
   process.once('beforeExit',()=>{
     process.stdin.ref();
     if(process.exitCode||active)send({id,failed:true});
     else send({id,body:JSON.stringify(output)});
   });
   if(!active)process.stdin.unref();
 });
 send({ready:true});
 `;
}
