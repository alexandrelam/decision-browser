// Wait for a quiet DOM and, for links, a new URL and replacement content.
export function settleExpression(kind: string, timeout: number, priorUrl: string, priorText: string) {
  const navigates = kind === "navigation";
  const duration = Math.max(1, Math.min(timeout, navigates ? 850 : 500));
  // Compare compact fingerprints without interpolating page strings.
  return `new Promise(resolve=>{
    const start=performance.now();
    let changed=start;
    let mutations=0;
    const observer=new MutationObserver(()=>{changed=performance.now();mutations++});
    observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
    const hash=${fingerprint.toString()};
    const interval=setInterval(()=>{
      const now=performance.now();
      const landed=${navigates} ? hash(location.href)!==${fingerprint(priorUrl)} &&
        (hash(document.body?.innerText.slice(0,2000)||"")!==${fingerprint(priorText.slice(0, 2000))} || now-start>650)
        : ${kind === "change" || kind === "combobox"} ? mutations>0 || (document.readyState==="complete" && now-start>=150 && !document.querySelector('[aria-busy="true"],progress:not([value])')) : true;
      if(now-start>=${duration} || (landed && document.readyState!=="loading" && now-changed>=${kind === "quiet" ? 180 : navigates ? 140 : 75})){
        clearInterval(interval);observer.disconnect();resolve(Math.round(now-start));
      }
    },35);
 })`;
}
function fingerprint(text: string) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return hash;
}
