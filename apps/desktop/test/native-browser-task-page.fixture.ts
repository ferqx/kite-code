/** A local page with two distinct, observable same-document actions and no remote assets. */
export const browserTaskPage = `<!doctype html>
<meta charset="utf-8"><title>西湖漫步 · 杭州一日游路线与沿途景点开放时间</title>
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<style>
*{box-sizing:border-box}body{margin:0;color:#18382f;background:#f8f8f3;font:16px system-ui;min-height:200vh}
header,section,.actions{display:flex;align-items:center}header{height:62px;padding:0 5%;gap:26px;background:white}
header strong{margin-right:auto;font-size:21px;letter-spacing:2px}header small{color:#6c7c74}
main{margin:24px auto;width:90%;max-width:1000px}.scene{overflow:hidden;position:relative;border-radius:16px;background:#edf2e5}
.scene svg{display:block;width:100%;height:260px}h1{font:700 44px serif;margin:0 0 10px;letter-spacing:4px}
article{position:absolute;top:25%;left:6%}article span{font-size:15px;letter-spacing:1px}section{justify-content:space-between;gap:12px;margin:25px 0}
button{cursor:pointer;background:white;font:600 15px system-ui;border:1px solid #bccbc4;border-radius:22px;padding:10px 20px;color:#245c54}
#route{background:#245c54;color:white;border-color:#245c54}#route[aria-expanded=true]{background:#164439}
#marker[aria-pressed=true]{background:#ffda88;color:#584118;border-color:#e5b657}
.actions{gap:10px}h2{font-size:22px;margin:0 0 6px}small{color:#6c7c74}ol{display:flex;justify-content:space-evenly;background:white;border-radius:12px;padding:24px 0;list-style:none;margin-bottom:26px}
li{font-weight:600;border-left:3px solid #91b5ab;padding-left:14px} li small{display:block;margin-top:6px}
[hidden]{display:none}output{padding-left:6px}
@media(max-width:650px){header small{display:none}.scene svg{height:155px}h1{font-size:25px}article{font-size:11px}article span{font-size:12px}section{align-items:start;flex-direction:column;margin:16px 0}h2{font-size:19px}ol{display:grid;grid-template-columns:1fr 1fr;padding:11px;gap:10px;font-size:13px}button{font-size:13px;padding:8px 14px}}
</style>
<header><strong>◒ 山行手记</strong><small>探索城市</small><small>周末路线</small><small>我的收藏</small></header>
<main>
<div class="scene">
  <svg viewBox="0 0 880 260" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x2="0.9" y2="0.5"><stop stop-color="#d4e9e3"/><stop offset="1" stop-color="#fae8c5"/></linearGradient>
      <linearGradient id="lake" x2=".12" y2="1"><stop stop-color="#d6e6ce"/><stop offset="1" stop-color="#7db4ae"/></linearGradient>
    </defs>
    <path fill="url(#sky)" d="M0 0h880v260H0z"/>
    <circle cx="610" cy="76" r="44" fill="#f8b979"/>
    <path fill="#b1cdbc" d="M0 175Q150 145 246 164Q353 154 422 114T541 90L643 135L711 120L810 75L900 80V218H0Z"/>
    <path fill="#7daaa1" d="M0 184L220 174Q365 205 450 135T655 160Q712 110 745 110T885 44V230H0Z"/>
    <path fill="#4c827d" d="M0 162Q30 148 74 166T244 194L530 191Q635 124 698 142T890 98V238H0Z"/>
    <path fill="url(#lake)" d="M0 190h900v78H0z"/>
    <path fill="#275e5b" d="M880 112Q814 104 745 146T514 197Q718 199 777 211L880 222Z"/>
    <g transform="translate(747 73)" fill="#244f4c">
      <path d="M-9 83L-5 15L0 0L5 15L9 83Z"/>
      <path id="eave" d="M-17 20Q-5 20 0 11Q6 20 17 20L8 23H-8Z"/>
      <use href="#eave" transform="translate(0 12) scale(1.08)"/><use href="#eave" transform="translate(0 24) scale(1.16)"/>
      <use href="#eave" transform="translate(0 36) scale(1.22)"/><use href="#eave" transform="translate(0 48) scale(1.32)"/>
    </g>
    <path fill="#285855" d="M0 168Q34 159 73 187L247 216L132 213L0 201Z"/>
    <path stroke="#fff8db" stroke-width="2" d="M511 201h85M549 206h72M528 212h34M571 222h53M191 234h133M346 204h35M420 250h142"/>
    <path fill="#3b5a56" d="M390 226h60l-9 6h-40zM424 222v-28l16 28z"/>
  </svg>
  <article><h1>西湖漫步</h1><span>杭州 · 湖畔一日游</span></article>
</div>
<section>
  <div><h2>沿着湖岸，走进杭州</h2><small>4 个停靠点　·　全程 6.2 公里　·　步行</small></div>
  <div class="actions"><button id="route" aria-expanded="false">查看路线</button><button id="marker">收藏行程</button></div>
</section>
<ol hidden><li>断桥残雪<small>09:00</small></li><li>平湖秋月<small>10:30</small></li><li>苏堤春晓<small>14:00</small></li><li>雷峰夕照<small>17:00</small></li></ol>
<button id="manual">有帮助</button><output>0</output>　<small id="receipt" role="status">未收藏</small>
</main>
<script>
document.querySelector('#route').addEventListener('click', (event) => {
  document.querySelector('ol').hidden = false;
  event.target.setAttribute('aria-expanded','true');
  event.target.textContent = '已展开路线';
});
document.querySelector('#manual').addEventListener('click', () => {
  document.querySelector('output').textContent++;
});
document.querySelector('#marker').addEventListener('click', async (event) => {
  const response = await fetch('/effect', { method: 'POST' });
  if (response.ok) {
    document.querySelector('#receipt').textContent = event.target.textContent = '已收藏';
    event.target.setAttribute('aria-pressed','true');
  }
});
</script>`;
