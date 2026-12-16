import type { VisualRevision } from '@kite-ai/client/visualize';
import { displayText } from '../i18n';

function download(row: VisualRevision, content: string, extension: 'csv' | 'html') {
  const type = extension === 'csv' ? 'text/csv' : 'text/html';
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.download = displayText('content', 'draftFilename', {
    0: String(row.title.replace(/[\\/:*?"<>|]/g, '-')),
    1: String(row.version),
    2: String(extension),
  });
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function chartCSV(row: VisualRevision, unit: string) {
  const field = (value: string) => {
    // Text columns must remain text in spreadsheets. Numeric points remain numeric, including negatives.
    const text = /^[=+@-]/u.test(value) ? `'${value}` : value;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return `\uFEFF${[[displayText('content', 'project'), unit ? displayText('content', 'value', { 0: String(unit) }) : displayText('content', 'exportValue')].map(field).join(','), ...row.data.map((point) => `${field(point.label)},${point.value}`)].join('\r\n')}\r\n`;
}
export function exportData(row: VisualRevision, unit: string) {
  download(row, chartCSV(row, unit), 'csv');
}

// This program runs only in the downloaded, offline document. All variable values
// come from escaped DOM text/attributes. Never interpolate a title, label or JSON into code.
const offline = `'use strict';
const one=(s,root=document)=>root.querySelector(s);
const all=(s,root=document)=>Array.from(root.querySelectorAll(s));
const editor=one('.box textarea');
if(editor){
 const box=one('.box'),go=one('.go'),attach=one('.attach'),menu=one('.addmenu');
 const bubble=document.createElement('div'),file=document.createElement('button');
 bubble.className='bubble';file.className='file';file.type='button';
 bubble.hidden=file.hidden=true;box.before(bubble,file);
 let selected='';
 function sync(){
   file.hidden=!selected;file.textContent=selected+'  ×';
   go.disabled=!editor.value.trim()&&!selected;
 }
 function send(){
   if(go.disabled)return;
   bubble.textContent=[selected,editor.value.trim()].filter(Boolean).join(' · ');
   bubble.hidden=false;editor.value='';selected='';sync();editor.focus();
 }
 one('button',attach).onclick=()=>{menu.hidden=!menu.hidden};
 document.addEventListener('click',e=>{if(!attach.contains(e.target))menu.hidden=true});
 for(const entry of all('button',menu)) entry.onclick=()=>{selected=entry.textContent.trim();sync();menu.hidden=true;editor.focus()};
 file.onclick=()=>{selected='';sync()};
 editor.oninput=sync;go.onclick=send;
 editor.onkeydown=e=>{
   if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&(box.hasAttribute('data-enter')||e.ctrlKey||e.metaKey)){
     e.preventDefault();send();
   }
 };
}
const rail=one('.rail');
if(rail){
 const search=one('input',rail),first=one('.item',rail);
 const groups=all('.rail > div');
 const pinned=groups.find(g=>one('.pin[aria-pressed=true]',g));
 const main=groups.find(g=>g!==pinned)||pinned;
 const empty=document.createElement('div');empty.className='empty';empty.textContent=rail.dataset.empty;rail.append(empty);
 let count=0;
 function filter(){
   const query=search?search.value.toLowerCase().trim():'';
   for(const row of all('.item',rail))row.hidden=!one('button',row).textContent.toLowerCase().includes(query);
   for(const section of groups)section.hidden=!one('.item:not([hidden])',section);
   empty.hidden=!!one('.item:not([hidden])',rail);
 }
 function select(row){for(const item of all('.item',rail)){item.toggleAttribute('data-active',item===row);one('button',item).setAttribute('aria-current',item===row?'page':'false')}}
 function pin(row,on){
   const button=one('.pin',row);
   button.setAttribute('aria-pressed',String(on));button.title=on?rail.dataset.unpin:rail.dataset.pin;
   button.setAttribute('aria-label',button.title+one('button',row).textContent);
   (on?pinned:row.original).append(row);filter();
 }
 for(const row of all('.item',rail))row.original=row.parentElement===pinned?main:row.parentElement;
 if(search)search.oninput=filter;
 rail.onclick=e=>{
   const button=e.target.closest('button');
   if(!button)return;
   if(button.closest('header')){
     const row=first.cloneNode(true);row.original=main;
     one('button',row).textContent=rail.dataset.newChat+' '+(++count);main.append(row);
     if(search)search.value='';
     if(one('.pin',row))pin(row,false);
     select(row);filter();return;
   }
   const row=button.closest('.item');
   if(!row)return;
   if(button.classList.contains('pin'))pin(row,button.getAttribute('aria-pressed')!=='true');
   else select(row);
 };
 filter();
}
const chart=one('.chart');
if(chart){
 const details=one('header small',chart),unit=chart.dataset.unit;
 for(const button of all('.series button',chart))button.onclick=()=>{
   const choose=button.getAttribute('aria-pressed')!=='true';
   for(const item of all('.series button',chart))item.setAttribute('aria-pressed',String(choose&&item===button));
   details.textContent=choose?button.title:unit;
 };
}`;
export async function exportPreview(row: VisualRevision, doc: Document) {
  const rail = doc.querySelector<HTMLElement>('.rail');
  if (rail)
    Object.assign(rail.dataset, {
      empty: displayText('content', 'noMatchingChats'),
      unpin: displayText('content', 'unpin'),
      pin: displayText('content', 'pin'),
      newChat: displayText('content', 'newChat'),
    });
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(offline));
  const token = btoa(String.fromCharCode(...new Uint8Array(hash)));
  const policy = doc.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')!;
  policy.content = policy.content.replace("script-src 'none'", `script-src 'sha256-${token}'`);
  const script = doc.createElement('script');
  script.textContent = offline;
  doc.body.append(script);
  doc.title = displayText('content', 'draftTitle', {
    0: String(row.title),
    1: String(row.version),
  });
  download(row, `<!doctype html>${doc.documentElement.outerHTML}`, 'html');
}
