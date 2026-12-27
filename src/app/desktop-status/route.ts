import { currentStaff } from "@/lib/auth";
import { desktopEnabled,desktopStatus } from "../../../desktop/runtime.mjs";
export const dynamic="force-dynamic";
export async function GET(){
 if(!desktopEnabled())return new Response(null,{status:404});
 if(!await currentStaff())return new Response(null,{status:401});
 return Response.json(desktopStatus(),{headers:{"Cache-Control":"no-store"}});
}
