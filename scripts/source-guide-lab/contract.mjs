const str={type:'string'},num={type:'number'}
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
export const schema=object({answer:str,openUrl:str,choices:{type:'array',items:object({id:str,title:str,explanation:str,question:str,targetId:str,page:num,x:num,y:num,width:num,height:num})}})
export function validate(value){
 if(!value||typeof value.answer!=='string'||value.answer.length>14000||typeof value.openUrl!=='string'||!Array.isArray(value.choices)||value.choices.length>8)throw Error('Invalid teaching response')
 if(value.openUrl&&!/^https?:\/\//.test(value.openUrl))throw Error('Only web navigation is supported')
 const ids=new Set();for(const c of value.choices){for(const key of ['id','title','explanation','question','targetId'])if(typeof c[key]!=='string'||c[key].length>6000)throw Error('Invalid choice text');if(ids.has(c.id))throw Error('Duplicate choice');ids.add(c.id);if(![c.page,c.x,c.y,c.width,c.height].every(Number.isFinite)||!Number.isInteger(c.page)||c.page<0||c.page>500||c.x<0||c.y<0||c.width<0||c.height<0||c.x+c.width>100.01||c.y+c.height>100.01)throw Error('Invalid source target')}
 return value
}
