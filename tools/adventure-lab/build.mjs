// オフラインの単一HTMLを作成。ゲームサーバーやDBは不要。
import ts from 'typescript';
import {readFileSync,writeFileSync} from 'node:fs';
import {goods,jewels} from './engine.mjs';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8').replace(/^\uFEFF/,'');
const ids=[30,...goods.flatMap(g=>g.value.map((_,i)=>g.id+i)),...jewels.map(j=>j[0])];
const icons=Object.fromEntries(ids.map(id=>[id,'data:image/png;base64,'+readFileSync(new URL('../../public/images/item-no-'+id+'.png',import.meta.url)).toString('base64')]));
const jolly='data:image/webp;base64,'+readFileSync(new URL('../../public/home/jolly-96.webp',import.meta.url)).toString('base64');
const costume=ts.transpileModule(read('../../src/adventure/costume.ts'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /gm,'');
const js=['const rules='+JSON.stringify({gear:JSON.parse(read('../../src/data/adventure.json')).gear}),costume,'const jollyURL='+JSON.stringify(jolly),'const icons='+JSON.stringify(icons),...['engine.mjs','scene.mjs','party.mjs','ui.mjs'].map(name=>read(name).replace(/^import rules .*$/m,'').replace(/^export /gm,''))].join('\n');
writeFileSync(process.argv[2]??'adventure-lab.html',read('index.html').replace('// GAME',()=>js));
