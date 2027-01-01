import { useEffect, useMemo, useState } from 'react'
import type { CardTag, TagCardQuery } from '../../../../shared/types'
import { workspaceRepository, captureWorkspaceGuard } from '../../platform/electronWorkspaceRepository'

export function useTagUsage(tags:CardTag[],query:TagCardQuery,revision:number){
  const [counts,setCounts]=useState(new Map<string,number[]>())
  const [failed,setFailed]=useState(false)
  const [retry,setRetry]=useState(0)
  const hierarchy=JSON.stringify(tags.map(t=>[t.id,t.parentId]))
  const map=useMemo(()=>new Map<string,string|null>(JSON.parse(hierarchy)),[hierarchy])
  const scope=JSON.stringify([query.projectIds,query.statuses,query.now])
  useEffect(()=>{

    let cancelled=false
    const active=captureWorkspaceGuard()
    const [projectIds,statuses,now]=JSON.parse(scope)
    setCounts(new Map());setFailed(false)
    async function load(){
      const page=await workspaceRepository.loadTagCards({tagIds:[],taggedOnly:true,includeTagSetCounts:true,projectIds,statuses,now},null,1)
      if(cancelled||!active())return
      const result=new Map<string,number[]>(Array.from(map.keys(),id=>[id,[0,0]]))
      for(const group of page.tagSetCounts??[]){
        const seen=new Set<string>()
        for(const id of new Set(group.tagIds)){
          const direct=result.get(id)
          if(direct) direct[0]+=group.count
          let current:string|null=id
          while(current && map.has(current) && !seen.has(current)){
            seen.add(current)
            result.get(current)![1]+=group.count
            current=map.get(current)??null
          }
        }
      }
      setCounts(result)
    }
    void load().catch(()=>{if(!cancelled&&active())setFailed(true)})
    return ()=>{cancelled=true}
  },[scope,map,retry,revision])
  return {counts,failed,setRetry}
}
