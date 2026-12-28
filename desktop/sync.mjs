// Transport contract: an authenticated server must authorize and validate
// every command, remember its ID and digest atomically, and return explicit
// acknowledgement. This worker does not grant permissions or trust arbitrary
// remote row patches. No production endpoint is configured by this module.
export class ReplicaSync {
 constructor(store,transport){this.store=store;this.transport=transport;this.running=null;this.status={state:'local',pending:store.pending().length};}
 sync(){
  if(this.running)return this.running;
  this.running=this.run().finally(()=>{this.running=null});
  return this.running;
 }
 async run(){
  try{
   this.status={state:'syncing',pending:this.store.pending().length};
   while(true){
    const command=this.store.pending()[0];
    if(!command)break;
    const response=await this.transport.push(command);
    if(response?.status==='conflict'){
     this.status={state:'conflict',pending:this.store.pending().length,command:command.command_id};
     return this.status;
    }
    if(!['applied','already-applied'].includes(response?.status)||response.id!==command.command_id||response.digest!==command.digest)throw Error('Unverified acknowledgement');
    this.store.acknowledge({id:response.id,digest:response.digest});
   }
   const generation=this.store.generation();
   const response=await this.transport.pull();
   if(response?.status!=='complete'||!response.snapshot)throw Error('Incomplete cloud snapshot');
   const installed=this.store.installSnapshot(response.snapshot,generation);
   this.status={state:installed.status==='applied'?'synced':'pending',pending:this.store.pending().length};
  }catch(error){
   this.status={state:['auth-required','staff-forbidden'].includes(error?.code)?'auth-required':'unreachable',pending:this.store.pending().length};
  }
  return this.status;
 }
}
