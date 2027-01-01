import struct
FORMATS={2:'?',3:'H',4:'b',5:'B',6:'h',7:'H',8:'i',9:'I',10:'q',11:'Q',12:'f',13:'d',0x18:'q',0x19:'Q'}
def fields(r,p,depth=0,klass=None,unboxed=False):
 if not p:return None
 klass=klass or r.s.u64(p);cl=r.cls(klass);out={'_address':hex(p),'_class':cl['namespace']+'.'+cl['name'],'_type_index':cl['type_index']}
 chain=[];c=cl
 while c:
  chain.append(c);par=int(c['parent'],16);c=r.cls(par) if par else None
 for c in reversed(chain):
  for f in c.get('fields',[]):
   o=f['offset']-(16 if unboxed else 0)
   if f.get('is_static') or o<0 or o>0x4000:continue
   addr=p+o;t=int(f['type_enum'],16);name=f['name']
   try:
    if t in FORMATS:out[name]=struct.unpack('<'+FORMATS[t],r.s.read(addr,struct.calcsize(FORMATS[t])))[0]
    elif t==14:
     v=r.s.u64(addr);n=r.s.u32(v+16) if v else 0
     out[name]=r.s.read(v+20,n*2).decode('utf-16-le') if v and n<4096 else None
    elif t==0x11:
     idx=f.get('type_index');k=r.klass(idx) if idx else 0
     out[name]=fields(r,addr,depth+1,k,True) if k and depth<2 else r.s.read(addr,16).hex()
    else:
     v=r.s.u64(addr);out[name]=hex(v)
     if v and depth<2 and (name in ['detail_','location_','spawnLocation_','treeInfo_','_entityCfg']):out[name]=fields(r,v,depth+1)
   except Exception as e:out[name]={'error':str(e)}
 return out