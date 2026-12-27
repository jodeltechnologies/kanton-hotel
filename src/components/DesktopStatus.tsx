"use client";
import { useEffect,useState } from "react";
import { useRouter } from "next/navigation";
type Status = {stage:boolean;state:string;pending:number};
export default function DesktopStatus(){
 const [status,setStatus]=useState<Status|null>(null);
 const router=useRouter();
 useEffect(()=>{
  let stopped=false;
  const update=async()=>{try{const r=await fetch("/desktop-status",{cache:"no-store"});if(r.ok&&!stopped)setStatus(await r.json());}catch{}};
  void update();const timer=setInterval(update,3000);return()=>{stopped=true;clearInterval(timer)};
 },[]);
 const state=status?.state;
 const text=state==="synced"?"Connected":state==="conflict"?"Sync conflict · Manager review needed":state==="auth-required"?"Sign in online to resume sync":state==="unreachable"?"Offline · Saved on this computer":state==="syncing"?"Synchronising":"Local storage";
 return <div className={"notice"+(state==="conflict"?" bad":"")} style={{marginBottom:14,display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
   <span><b>{status?.stage?"Staging test · ":"Local test · "}{text}</b> · {status?.pending??0} pending sync</span>
   <button className="btn ghost sm" onClick={()=>router.refresh()}>Refresh records</button>
 </div>;
}
