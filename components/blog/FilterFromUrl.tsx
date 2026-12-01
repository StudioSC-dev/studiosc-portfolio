import { PROJECT_FILTERS } from "./writing";

/**
 * Applies `?project=<value>` before the first paint, ahead of hydration.
 *
 * The page is static, so the server HTML shows every row and the full count
 * (what a visitor without JavaScript sees). This inline script runs as the
 * browser parses the list, dropping the rows that do not match, and setting
 * the count and the pressed filter to what the first client render produces,
 * so the deep link opens filtered on first render and hydration matches. Place it directly
 * after the list.
 */
const script = (filters: string[]) => `(function(){try{
var values=${JSON.stringify(PROJECT_FILTERS.map((f) => f.value))};
var v=new URLSearchParams(location.search).get("project");
var at=values.indexOf(v);
if(!v||v==="all"||at<0)return;
var s=document.currentScript;var ol=s.previousElementSibling;var root=s.parentElement;
var f=${JSON.stringify(filters)};var n=0;
for(var i=f.length-1;i>=0;i--){if(f[i]===v)n++;else ol.children[i].remove();}
root.querySelector("[aria-live]").textContent=n+" of "+f.length+" posts";
var buttons=root.querySelectorAll('[role="group"] button');
for(var j=0;j<buttons.length;j++){var on=j===at;var b=buttons[j];
b.setAttribute("aria-pressed",String(on));
b.className=b.className.replace(on?"bg-transparent text-ink":"bg-ink text-gallery",on?"bg-ink text-gallery":"bg-transparent text-ink");}
}catch(e){}})();`;

export default function FilterFromUrl({ filters }: { filters: string[] }) {
  return <script dangerouslySetInnerHTML={{ __html: script(filters) }} />;
}
