import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export function scanUiSource(source:string, text:string) {
  const file=ts.createSourceFile(source,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const items: {source:string;line:number;tag:string;signature:string;handlers:Record<string,string>;feature?:string;topic?:string;dynamicTopic?:string}[]=[];
  /** The fixed topic an element of the page (not a component) carries: F1 on any control inside it opens that topic. */
  const fixedTopic=(node:ts.JsxElement)=>{
    if(!/^[a-z]/.test(node.openingElement.tagName.getText(file))) return undefined;
    for(const attr of node.openingElement.attributes.properties)
      if(ts.isJsxAttribute(attr)&&attr.name.getText(file)==='data-help-topic'&&attr.initializer&&ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
    return undefined;
  };
  const visit=(node:ts.Node,inherited?:string)=>{
    if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)) {
      const handlers:Record<string,string>={};
      let feature:string|undefined,topic:string|undefined,dynamicTopic:string|undefined;
      for(const attr of node.attributes.properties) if(ts.isJsxAttribute(attr)) {
        const name=attr.name.getText(file),value=attr.initializer;
        if(/^on[A-Z]/.test(name)&&value) handlers[name]=value.getText(file);
        if(name==='data-help-feature'&&value&&ts.isStringLiteral(value)) feature=value.text;
        if(name==='data-help-topic'&&value) {
          if(ts.isStringLiteral(value)) topic=value.text; else dynamicTopic=value.getText(file);
        }
      }
      if(!feature&&!topic&&!dynamicTopic) topic=inherited;
      if(Object.keys(handlers).length) {
        const tag=node.tagName.getText(file);
        const signature=tag+'|'+Object.entries(handlers).sort().map(([key,value])=>key+':'+value.replace(/\s+/g,'')).join('|');
        items.push({source,line:file.getLineAndCharacterOfPosition(node.getStart(file)).line+1,tag,signature,handlers,feature,topic,dynamicTopic});
      }
    }
    // What a portal shows is not inside the page element around its source text.
    const portal=ts.isCallExpression(node)&&/createPortal$/.test(node.expression.getText(file));
    const within=portal?undefined:ts.isJsxElement(node)?fixedTopic(node)??inherited:inherited;
    ts.forEachChild(node,child=>visit(child,within));
  };
  visit(file);return items;
}
export function scanLiveUi(root='src') {
  const files:string[]=[];
  const walk=(dir:string)=>{for(const entry of readdirSync(dir,{withFileTypes:true})) {
    const path=dir+'/'+entry.name;
    if(entry.isDirectory()) walk(path);
    else if(/\.tsx$/.test(path)&&!/(?:\.test\.|\.spec\.|\/__tests__\/)/.test(path)) files.push(path);
  }};
  walk(root);
  const items=files.sort().flatMap(source=>scanUiSource(source,readFileSync(source,'utf8')));
  const fingerprint=createHash('sha256').update(JSON.stringify(items.map(({source,signature,feature,topic,dynamicTopic})=>({source,signature,feature,topic,dynamicTopic})))).digest('hex');
  return {files:files.length,fingerprint,items};
}
