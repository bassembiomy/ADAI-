/**
 * Navigation of a report: a bar with Back, Forward, Contents and Top (also Alt+Left, Alt+Right), so that a followed
 * link can be undone, also in the preview of the app where the browser's Back does not return. Needs `.report` around
 * the text, `id="contents"` on the contents heading and the styles of `reportStyles`.
 */
export const REPORT_NAV_BAR = `<nav class="report-nav" aria-label="Report navigation"><button type="button" data-nav="back" title="Back" disabled>&#8592; Back</button><button type="button" data-nav="forward" title="Forward" disabled>Forward &#8594;</button><button type="button" data-nav="contents" title="Go to the table of contents">Contents</button><button type="button" data-nav="top" title="Go to the top of the report">Top</button></nav>`;

/** The text of a script; `REPORT_NAV_SCRIPT` has it with its tags. */
export const REPORT_NAV_JS = `(function(){
var back=[],fwd=[],bar=null,hlTimer=null;
function btn(a){return bar&&bar.querySelector('[data-nav="'+a+'"]');}
function barH(){return bar?bar.getBoundingClientRect().height:0;}
function labelHere(){var limit=barH()+16,best=null,hs=document.querySelectorAll('.report h1,.report h2,.report h3,.report h4,.report h5,.report h6');for(var i=0;i<hs.length;i++){if(hs[i].getBoundingClientRect().top<=limit)best=hs[i];else break;}var t=best&&(best.textContent||'').replace(/\\s+/g,' ').trim();return t||'start of report';}
function cur(){return{x:window.scrollX,y:window.scrollY,label:labelHere()};}
function here(){return cur();}
function refresh(){var b=btn('back'),f=btn('forward');if(b){b.disabled=!back.length;b.title=back.length?'Back to: '+back[back.length-1].label:'Back';}if(f){f.disabled=!fwd.length;f.title=fwd.length?'Forward to: '+fwd[fwd.length-1].label:'Forward';}}
function highlight(el){if(hlTimer){clearTimeout(hlTimer);hlTimer=null;}var old=document.querySelectorAll('.nav-target');for(var i=0;i<old.length;i++)old[i].classList.remove('nav-target');if(!el||!el.classList)return;el.classList.add('nav-target');hlTimer=setTimeout(function(){el.classList.remove('nav-target');hlTimer=null;},1800);}
function goTo(el){var top=el.getBoundingClientRect().top+window.scrollY-barH()-8;window.scrollTo(window.scrollX,Math.max(0,top));highlight(el);}
function follow(id){var el=document.getElementById(id);if(!el)return false;clearRet();back.push(here());fwd.length=0;goTo(el);refresh();return true;}
function go(from,to){if(!from.length)return;to.push(here());var p=from.pop();window.scrollTo(p.x,p.y);refresh();}
function clearRet(){var o=document.querySelectorAll('.req-return');for(var i=0;i<o.length;i++)o[i].parentNode.removeChild(o[i]);}
function doBack(){clearRet();go(back,fwd);}
function doFwd(){clearRet();go(fwd,back);}
document.addEventListener('click',function(e){
if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
var t=e.target;if(!t||!t.closest)return;
var rb=t.closest('.req-return');
if(rb){e.preventDefault();doBack();return;}
var nb=t.closest('[data-nav]');
if(nb&&bar&&bar.contains(nb)){if(nb.disabled)return;var k=nb.getAttribute('data-nav');
if(k==='back')doBack();else if(k==='forward')doFwd();else if(k==='contents')follow('contents');else if(k==='top'){back.push(here());fwd.length=0;window.scrollTo(0,0);refresh();}
return;}
var a=t.closest('a');if(!a)return;
var h=a.getAttribute('href')||a.getAttribute('xlink:href')||'';
if(h.charAt(0)!=='#'||h.length<2)return;
var id=h.slice(1);try{id=decodeURIComponent(id);}catch(_){}
if(!document.getElementById(id))return;
e.preventDefault();follow(id);
if(a.classList&&a.classList.contains('req-ref')){var src=a.closest('.req-spec'),dst=document.getElementById(id),spec=dst&&dst.closest('.req-spec');
if(src&&spec){var hd=src.querySelector('.req-spec-head'),b=document.createElement('button');b.type='button';b.className='req-return';b.textContent='\u21a9 Back to '+((hd&&hd.textContent)||'').replace(/\\s+/g,' ').trim();spec.appendChild(b);}}
});
document.addEventListener('keydown',function(e){
if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
if(e.key==='ArrowLeft'){e.preventDefault();doBack();}else if(e.key==='ArrowRight'){e.preventDefault();doFwd();}
});
function init(){bar=document.querySelector('.report-nav');refresh();}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();`;

export const REPORT_NAV_SCRIPT = `<script>${REPORT_NAV_JS}</script>`;
