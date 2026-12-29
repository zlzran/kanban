import { useContext, useState } from 'react'
import type { CardTag } from '../../../../shared/types'
import { tagPath } from '../../domain/tagTree'
import { localize as l } from '../../contexts/LanguageContext'
import { TagRules } from './TagRules'

export function CategorySettings({tag,tags,pinned,pin,close,children}:{
  children:React.ReactNode;tag:CardTag;tags:CardTag[];pinned:boolean;pin:()=>void;close:()=>void
}){
  const {prefs,save,manage}=useContext(TagRules)
  const root=tag.id
  const [color,single]=(prefs[root]??(tag.parentId?'|0':'#168578|0')).split('|')
  const [target,setTarget]=useState('')
  const [action,setAction]=useState('')
  const [busy,setBusy]=useState(false)
  const [verification,setVerification]=useState('')
  const paths=new Map(tags.map(t=>[t.id,t]))
  const branch=new Set([root])
  const branches=new Map<string,string[]>()
  for(const item of tags)if(item.parentId){
    const list=branches.get(item.parentId)??[]
    list.push(item.id);branches.set(item.parentId,list)
  }
  for(const id of branch)for(const child of branches.get(id)??[])branch.add(child)
  branch.delete(root)
  const dest=paths.get(target)
  const settings=action==='settings'
  const toggle=(next:string)=>{setAction(action===next?'':next);setVerification('');setTarget('')}
  return <div className="tag-tools">
    {children}
    <button onClick={pin}>{pinned?l('取消置顶','Unpin'):l('置顶','Pin')}</button>
    <button onClick={()=>toggle('settings')} aria-expanded={settings}>{l('标签设置','Tag settings')}</button>
    {settings && <><div>
          {['#168578','#396EC4','#9257BA','#B24668','#AF651D','#657283'].map(hex=>
            <button key={hex} aria-label={hex} style={{background:hex,color:'white',borderRadius:'50%',width:28,height:28}} onClick={()=>void save?.(root,hex+'|'+single)}>{hex===color?'✓':''}</button>)}
    </div>
    {tag.parentId?<button onClick={()=>void save?.(root,'|0')}>{l('继承分类颜色','Inherit color')}</button>:
      <label><input type="checkbox" checked={single==='1'} onChange={e=>void save?.(root,color+(e.target.checked?'|1':'|0'))}/>{l('分类单选','Single choice')}</label>}
    </>}
    {tags.length>1 && <button disabled={busy} onClick={()=>toggle('merge')}>{l('合并标签','Merge tags')}</button>}
    {branch.size>0 && <button disabled={busy} onClick={()=>toggle('delete')}>{l('连同子标签删除','Delete with subtags')}</button>}
    {action==='merge' && <select disabled={busy} value={target} onChange={e=>setTarget(e.target.value)}>
      <option value="">{l('选择合并目标','Select destination')}</option>
      {tags.filter(t=>t.id!==root).map(t=><option key={t.id} value={t.id}>{tagPath(t,paths)}</option>)}
    </select>}
    {(action==='delete'||action==='merge') && <>
      <p>{action==='merge'?l('全部直接关联的卡片将转到目标标签。原标签移到已删除，子标签保留。恢复原标签不会撤回合并。','Move all direct links and delete the source. Subtags stay. Restoring the source will not reverse this merge.'):
        l('移到已删除的标签数量','Tags to be deleted')+' '+(branch.size+1)}</p>
      {action==='delete' && <input value={verification} onChange={event=>setVerification(event.target.value)} placeholder={l('输入标签名称确认','Enter tag name to confirm')}/>}
      <button disabled={busy || (action==='delete' && verification!==tag.title) || (action==='merge'&&!dest)} onClick={async()=>{
        setBusy(true)
        if(await manage?.(tag,action==='merge'?dest:undefined,[...branch]))close()
        else {setBusy(false);setAction('')}
      }}>{l('确认操作','Confirm')}</button>
    </>}
  </div>
}
