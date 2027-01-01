import type { Json } from '@kite-ai/agent/extensions';
import type { AccessibleDocument, PageNode } from './accessibility';
import { denied, editable, inputContext, type SendCommand } from './inputs';

// Only ordinary control metadata crosses this boundary. Never read the
// contents of a field, event handlers, inline code, or the document's HTML.
const attributes = new Set([
  'href',
  'id',
  'role',
  'type',
  'title',
  'alt',
  'placeholder',
  'data-testid',
  'for',
  'name',
  'aria-label',
  'aria-expanded',
  'aria-disabled',
  'aria-checked',
  'aria-selected',
  'aria-pressed',
  'aria-required',
  'disabled',
  'readonly',
  'required',
  'multiple',
  'class',
  'lang',
  'dir',
  'tabindex',
  'hidden',
  'inert',
  'aria-current',
  'aria-haspopup',
  'aria-live',
  'aria-busy',
  'aria-invalid',
  'aria-level',
  'aria-orientation',
  'aria-multiselectable',
  'aria-readonly',
  'aria-sort',
  'colspan',
  'rowspan',
  'scope',
  'open',
  'size',
  'maxlength',
  'minlength',
]);

const inspect = `function (property, attribute, expected) {
  if (!(this instanceof Element) || !this.isConnected || this.ownerDocument !== document)
    return {error:'browser_stale_element'};
  const box=this.getBoundingClientRect();
  if(property==='captureBox'){
    // No scrolling or clipping of a partially visible control. Use the same
    // CSS pixel scale as the normalized viewport returned by Main.
    const x=Math.floor(box.left), y=Math.floor(box.top);
    const width=Math.ceil(box.right)-x,height=Math.ceil(box.bottom)-y;
    if(this.getClientRects().length!==1||box.width<1||box.height<1||x<0||y<0||
      x+width>innerWidth||y+height>innerHeight||
      !this.checkVisibility({opacityProperty:true,visibilityProperty:true})||
      !this.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)))
      return {error:'browser_page_image_blocked'};
    return {value:{x,y,width,height}};
  }
  if(property==='getValue'){
    const editable=${editable};
    if(expected&&Array.isArray(expected.values)&&this instanceof HTMLSelectElement){
      const selected=Array.from(this.selectedOptions,o=>expected.by==='label'?o.label:o.value);
      const matchesLastSelection=selected.length===expected.values.length&&expected.values.every(v=>selected.includes(v));
      return {value:{matchesLastSelection}};
    }
    if(typeof expected!=='string'||!editable(this))return {error:'browser_property_not_applicable'};
    const matchesLastFill=(this.isContentEditable?this.innerText:this.value)===expected;
    return {value:{matchesLastFill}};
  }
  if(property==='getHTML'){
    // Project only known, inert tag names. No attributes, text, live values
    // or URLs. The caller can separately request visible text from a control.
    const tags=new Set('a button input select option optgroup textarea label img svg span div ul ol li p b i em strong small summary details progress meter output table tr td th'.split(' '));
    let count=0;
    function project(el,depth){
      if(++count>256||depth>16)return null;
      if(el.matches('script,style,template,iframe,object,embed,noscript,[hidden]'))return '';
      const tag=tags.has(el.localName)?el.localName:'span';
      if(tag==='input'||tag==='img')return '<'+tag+'>';
      let html='<'+tag+'>';
      if(!el.matches('textarea,[contenteditable]')){
        for(const child of el.children){
          const nested=project(child,depth+1);
          if(nested===null)return null;
          html+=nested;
        }
      }
      return html+'</'+tag+'>';
    }
    const html=project(this,0);
    return html===null?{error:'browser_locator_incomplete'}:{value:html};
  }
  if (property==='getText') {
    // A label can differ from rendered text. Never return field contents.
    const editor='input,textarea,select,[contenteditable],[role="textbox"],[role="searchbox"],[role="spinbutton"]';
    if(this.closest(editor)||this.querySelector(editor))return {error:'browser_property_not_applicable'};
    const value=this instanceof HTMLElement && this.getClientRects().length ? this.innerText : '';
    if (value.length>16384) return {error:'browser_attribute_too_long'};
    return {value};
  }
  if (property==='isVisible') {
    const style=getComputedStyle(this);
    return {value:box.width>0 && box.height>0 && style.visibility!=='hidden' &&
      style.visibility!=='collapse' && !this.closest('[hidden]')};
  }
  if (property==='getBox') return {value:{x:box.x,y:box.y,width:box.width,height:box.height}};
  if (property==='isEnabled') return {value:!this.closest(':disabled,[aria-disabled="true"],[inert]')};
  if (property==='isChecked') {
    if (this instanceof HTMLInputElement && ['checkbox','radio'].includes(this.type))
      return {value:this.indeterminate?'mixed':this.checked};
    const state=this.getAttribute('aria-checked');
    if (['true','false','mixed'].includes(state))return {value:state==='mixed'?'mixed':state==='true'};
    return {error:'browser_property_not_applicable'};
  }
  if (property==='getAttribute') {
    if(attribute==='href'){
      if(!(this instanceof HTMLAnchorElement)||!this.hasAttribute('href'))return {value:null};
      // Do not return query data, login callbacks, opaque ids or external destinations.
      let target;
      try{target=new URL(this.href)}catch{return {value:null}}
      if(!['http:','https:'].includes(target.protocol)||target.origin!==location.origin||
         target.username||target.password||target.hash||target.search||target.href.length>512||
         target.href!==target.origin+target.pathname||
         !/^[/](?:[a-zA-Z][a-zA-Z0-9_.-]{0,31}[/]){0,8}(?:[a-zA-Z][a-zA-Z0-9_.-]{0,31})?$/.test(target.pathname)||
         /(?:auth|token|session|secret|password|reset|verify|signin|oauth|callback|confirm|invite|logout)/i.test(target.pathname))return {value:null};
      return {value:target.href};
    }
    const value=this.getAttribute(attribute);
    if (value !== null && value.length>1024) return {error:'browser_attribute_too_long'};
    if(value===null)return {value:null};
    const allowed={
      dir:['ltr','rtl','auto'],scope:['row','col','rowgroup','colgroup'],
      'aria-expanded':['true','false','undefined'],'aria-disabled':['true','false'],
      'aria-checked':['true','false','mixed','undefined'],'aria-selected':['true','false','undefined'],
      'aria-pressed':['true','false','mixed','undefined'],'aria-required':['true','false'],
      hidden:['','hidden','until-found'],inert:['','inert'],open:['','open'],
      'aria-current':['page','step','location','date','time','true','false'],
      'aria-haspopup':['true','false','menu','listbox','tree','grid','dialog'],
      'aria-live':['off','polite','assertive'],'aria-busy':['true','false'],
      'aria-invalid':['grammar','spelling','true','false'],
      'aria-orientation':['vertical','horizontal','undefined'],
      'aria-multiselectable':['true','false'],'aria-readonly':['true','false'],
      'aria-sort':['ascending','descending','other','none'],
    };
    if(allowed[attribute]&&!allowed[attribute].includes(value.toLowerCase()))
      return {error:'browser_property_not_applicable'};
    if(['tabindex','aria-level','colspan','rowspan','size','maxlength','minlength'].includes(attribute)&&
       !/^-?[0-9]{1,7}$/.test(value))return {error:'browser_property_not_applicable'};
    if(attribute==='lang'&&!/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(value))
      return {error:'browser_property_not_applicable'};
    if(attribute==='class'){
      if(value==='')return {value};
      if(value.length>256||this.closest('input[type=password i],input[autocomplete~=one-time-code i],[autocomplete~=current-password i],[autocomplete~=new-password i]')||
        !/^[a-zA-Z_-][a-zA-Z0-9_-]{0,39}(?: [a-zA-Z_-][a-zA-Z0-9_-]{0,39}){0,15}$/.test(value.trim())||
        /token|secret|auth|password|passwd|session|cookie|bearer|credential|private|otp|api[-_]?key|[0-9]{5}|[a-zA-Z0-9]{24}/i.test(value))
        return {error:'browser_property_not_applicable'};
    }
    return {value};
  }
  if (property==='getStyles') {
    const computed=getComputedStyle(this);
    return {value:Object.fromEntries(['display','visibility','opacity','position','color',
      'backgroundColor','fontSize','fontWeight','lineHeight','overflow','textAlign',
      'width','height','minWidth','minHeight','maxWidth','maxHeight','boxSizing',
      'paddingTop','paddingRight','paddingBottom','paddingLeft','marginTop','marginRight',
      'marginBottom','marginLeft','borderTopWidth','borderRightWidth','borderBottomWidth',
      'borderLeftWidth','borderRadius','borderTopColor','borderTopStyle','fontStyle','letterSpacing',
      'whiteSpace','textDecorationLine','textOverflow','overflowX','overflowY','pointerEvents',
      'alignItems','justifyContent','flexDirection','rowGap','columnGap','direction','zIndex']
      .map(key=>[key,computed[key]]))};
  }
  return {error:'browser_control_arguments_invalid'};
}`;

export async function inspectElement(
  send: SendCommand,
  node: PageNode,
  property: string,
  attribute?: string,
  expected?: Json,
): Promise<Json> {
  if (
    property === 'getAttribute' ? !attribute || !attributes.has(attribute) : attribute !== undefined
  )
    denied('browser_control_arguments_invalid');
  const executionContextId = await inputContext(send);
  const resolved = (await send('DOM.resolveNode', {
    backendNodeId: node.backendNodeId,
    executionContextId,
  })) as { object?: { objectId?: string } };
  const objectId = resolved.object?.objectId;
  if (!objectId) denied('browser_stale_element');
  try {
    const reply = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: inspect,
      arguments: [{ value: property }, { value: attribute ?? null }, { value: expected ?? null }],
      returnByValue: true,
    })) as {
      exceptionDetails?: unknown;
      result?: { value?: { value?: Json; error?: string } };
    };
    const result = reply.result?.value;
    if (reply.exceptionDetails || !result) denied('browser_observation_stale');
    if (result.error) denied(result.error);
    if (result.value === undefined) denied('browser_control_arguments_invalid');
    return property === 'isEnabled' ? !node.disabled && result.value === true : result.value;
  } finally {
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

// Resolve exact attribute matches against the same AX nodes as the current
// observation. The script never supplies CSS, a JS expression or a node id.
const query = `function (key, value) {
  if(key==='focused'){
    const node=document.activeElement;
    return node&&node.isConnected&&node!==document.body&&node!==document.documentElement?[node]:[];
  }
  const matches=[];
  for (const el of document.querySelectorAll('['+key+']')) {
    if(el.getAttribute(key)===value) matches.push(el);
    if(matches.length>200)break;
  }
  return matches;
}`;
export async function locateElements(
  send: SendCommand,
  document: AccessibleDocument,
  navigation: number,
  attribute: Json | undefined,
  value: Json | undefined,
) {
  if (
    typeof attribute !== 'string' ||
    !['placeholder', 'title', 'alt', 'data-testid', 'focused'].includes(attribute) ||
    (attribute === 'focused' && value !== 'current') ||
    typeof value !== 'string' ||
    !value ||
    value.length > 1000
  )
    denied('browser_control_arguments_invalid');
  const executionContextId = await inputContext(send);
  const objectGroup = 'kite.locator';
  try {
    const reply = (await send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: query,
      objectGroup,
      arguments: [{ value: attribute }, { value }],
      returnByValue: false,
    })) as { result?: { objectId?: string }; exceptionDetails?: unknown };
    if (reply.exceptionDetails || !reply.result?.objectId) denied('browser_observation_stale');
    const properties = (await send('Runtime.getProperties', {
      objectId: reply.result.objectId,
      ownProperties: true,
    })) as { result?: Array<{ name: string; value?: { objectId?: string; value?: unknown } }> };
    const items = properties.result?.filter((p) => /^\d+$/.test(p.name));
    if (
      !items ||
      items.length > 200 ||
      items.length !== properties.result?.find((p) => p.name === 'length')?.value?.value
    )
      denied('browser_locator_incomplete');
    const matches: string[] = [];
    for (const item of items) {
      const objectId = item.value?.objectId;
      if (!objectId) denied('browser_observation_stale');
      const target = (await send('DOM.describeNode', { objectId, depth: 0 })) as {
        node?: { backendNodeId: number };
      };
      const ref = target.node && document.observedRef(target.node.backendNodeId, navigation);
      if (!ref) denied('browser_locator_incomplete');
      matches.push(ref);
    }
    return matches;
  } finally {
    await send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}
