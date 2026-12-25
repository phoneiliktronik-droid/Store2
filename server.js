const http=require('http'),fs=require('fs'),crypto=require('crypto'),{DatabaseSync}=require('node:sqlite');
const {ADMIN_PASSWORD='',PORT=3000,DB_FILE='store.db',FEE_HOME='600',FEE_DESK='400'}=process.env;
if(ADMIN_PASSWORD.length<10){console.error('ADMIN_PASSWORD must be 10+ characters');process.exit(1)}
const db=new DatabaseSync(DB_FILE);
db.exec(`CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY,name TEXT,description TEXT,category TEXT,image TEXT,price INTEGER,old_price INTEGER,stock INTEGER CHECK(stock>=0),active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,name TEXT,phone TEXT,wilaya TEXT,address TEXT,delivery TEXT,items TEXT,fee INTEGER,total INTEGER,status TEXT DEFAULT 'جديد',created TEXT DEFAULT CURRENT_TIMESTAMP)`);
const STATUS=['جديد','مؤكد','مشحون','مسلم','ملغى'],tokens=new Map(),hits=new Map();
const fail=(m,c=400)=>{throw Object.assign(new Error(m),{c})};
const text=(v,max,req=true)=>{v=String(v??'').trim();if((req&&!v)||v.length>max)fail('تحقق من الحقول');return v};
const int=v=>{v=Number(v);if(!Number.isInteger(v)||v<0||v>1e8)fail('رقم غير صالح');return v};
function limit(key,max){const now=Date.now(),a=(hits.get(key)||[]).filter(t=>now-t<600000);if(a.length>=max)fail('محاولات كثيرة، انتظر قليلا',429);hits.set(key,[...a,now])}
function tx(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
function order(b){
 const phone=text(b.phone,10);if(!/^0[5-7]\d{8}$/.test(phone))fail('رقم الهاتف غير صحيح');
 const delivery=b.delivery==='desk'?'desk':'home',fee=int(delivery==='desk'?FEE_DESK:FEE_HOME);
 if(!Array.isArray(b.items)||!b.items.length||b.items.length>30)fail('السلة فارغة');
 const info=[text(b.name,80),phone,text(b.wilaya,60),text(b.address,200)];
 return tx(()=>{let total=fee;const items=b.items.map(i=>{const q=int(i.qty),p=db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(int(i.id));
   if(!p||!q||p.stock<q)fail('الكمية غير متوفرة'+(p?': '+p.name:''));
   db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(q,p.id);total+=p.price*q;return{id:p.id,name:p.name,price:p.price,qty:q}});
  const id='CMD-'+crypto.randomBytes(5).toString('hex').toUpperCase();
  db.prepare('INSERT INTO orders(id,name,phone,wilaya,address,delivery,items,fee,total) VALUES(?,?,?,?,?,?,?,?,?)').run(id,...info,delivery,JSON.stringify(items),fee,total);
  return{id,total}})}
async function api(req,path,b){
 const m=req.method,ip=req.socket.remoteAddress;
 if(m==='GET'&&path==='/api/products')return{products:db.prepare('SELECT * FROM products WHERE active=1 ORDER BY id DESC').all(),fees:{home:+FEE_HOME,desk:+FEE_DESK}};
 if(m==='POST'&&path==='/api/orders'){limit('o'+ip,10);return order(b)}
 if(m==='POST'&&path==='/api/track'){limit('t'+ip,20);return db.prepare('SELECT id,status,total FROM orders WHERE id=? AND phone=?').get(text(b.id,20),text(b.phone,10))||fail('لم نجد الطلب',404)}
 if(m==='POST'&&path==='/api/login'){limit('l'+ip,5);const h=s=>crypto.createHash('sha256').update(String(s)).digest();
  if(!crypto.timingSafeEqual(h(b.password),h(ADMIN_PASSWORD)))fail('كلمة المرور خاطئة',401);
  const t=crypto.randomBytes(32).toString('hex');tokens.set(t,Date.now()+28800000);return{token:t}}
 if(!(tokens.get((req.headers.authorization||'').slice(7))>Date.now()))fail('غير مصرح',401);
 if(m==='GET'&&path==='/api/admin/orders')return db.prepare('SELECT * FROM orders ORDER BY created DESC').all();
 if(m==='POST'&&path==='/api/admin/status')return tx(()=>{const o=db.prepare('SELECT * FROM orders WHERE id=?').get(text(b.id,20));
  if(!o||!STATUS.includes(b.status))fail('طلب غير صالح');if(o.status==='ملغى')fail('الطلب ملغى نهائيا');
  if(b.status==='ملغى')for(const i of JSON.parse(o.items))db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(i.qty,i.id);
  db.prepare('UPDATE orders SET status=? WHERE id=?').run(b.status,o.id);return{ok:1}});
 if(m==='POST'&&path==='/api/admin/product'){
  if(b.remove){db.prepare('UPDATE products SET active=0 WHERE id=?').run(int(b.id));return{ok:1}}
  const image=text(b.image,500,false);if(image&&!/^https:\/\//.test(image))fail('رابط الصورة يجب أن يبدأ بـ https');
  const v=[text(b.name,100),text(b.description,1000,false),text(b.category,50),image,int(b.price),int(b.old_price||0),int(b.stock)];
  if(b.id)db.prepare('UPDATE products SET name=?,description=?,category=?,image=?,price=?,old_price=?,stock=? WHERE id=?').run(...v,int(b.id));
  else db.prepare('INSERT INTO products(name,description,category,image,price,old_price,stock) VALUES(?,?,?,?,?,?,?)').run(...v);
  return{ok:1}}
 fail('غير موجود',404)}
http.createServer(async(req,res)=>{const path=req.url.split('?')[0];
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');
 if(!path.startsWith('/api/')){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(fs.readFileSync(__dirname+'/public/index.html'))}
 let out,code=200;try{let raw='';for await(const c of req){raw+=c;if(raw.length>20000)fail('طلب كبير',413)}
  out=await api(req,path,raw?JSON.parse(raw):{})}catch(e){code=e.c||500;out={error:e.c?e.message:'حدث خطأ'}}
 res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(out))}).listen(PORT,()=>console.log('http://localhost:'+PORT));
