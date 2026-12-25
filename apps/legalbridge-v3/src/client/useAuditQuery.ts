import {useEffect, useState} from "react";
import {api} from "./api.js";
export type AuditQuery<T> = {status:"loading"|"idle"} | {status:"error"; error:string} | {status:"ready"; data:T; checkedAt:string};
/** 画面の問い合わせ単位を分ける。失敗・別条件・再取得中に古い結果を成功として表示しない。 */
export function useAuditQuery<T>(path:string|null, revision=0): AuditQuery<T> {
  const key=JSON.stringify([path,revision]);
  const initial:AuditQuery<T>=path?{status:"loading"}:{status:"idle"};
  const [result,setResult]=useState<{key:string; value:AuditQuery<T>}>(()=>({key,value:initial}));
  // A→B→A と切り替えても、以前の A の結果を再取得前に復活させない。
  if(result.key!==key)setResult({key,value:initial});
  useEffect(()=>{
    if(!path)return;
    let live=true;
    api.get<T>(path).then(data=>{
      if(live)setResult({key,value:{status:"ready",data,checkedAt:new Date().toISOString()}});
    }).catch(error=>{
      if(live)setResult({key,value:{status:"error",error:error?.message??String(error)}});
    });
    return ()=>{live=false;};
  },[key]);
  return !path?{status:"idle"}:result.key===key?result.value:initial;
}
