import ctypes as c,struct,os,json,time
from game_process import identity_from_handle, identity_matches
from ctypes import wintypes as w
k=c.WinDLL('kernel32',use_last_error=True);n=c.WinDLL('ntdll')
k.OpenProcess.argtypes=[w.DWORD,w.BOOL,w.DWORD];k.OpenProcess.restype=w.HANDLE
k.GetCurrentProcess.restype=w.HANDLE;k.CloseHandle.argtypes=[w.HANDLE]
k.DuplicateHandle.argtypes=[w.HANDLE,w.HANDLE,w.HANDLE,c.POINTER(w.HANDLE),w.DWORD,w.BOOL,w.DWORD];k.DuplicateHandle.restype=w.BOOL
k.GetProcessId.argtypes=[w.HANDLE];k.GetProcessId.restype=w.DWORD
k.TerminateProcess.argtypes=[w.HANDLE,w.UINT];k.TerminateProcess.restype=w.BOOL
k.WaitForSingleObject.argtypes=[w.HANDLE,w.DWORD];k.WaitForSingleObject.restype=w.DWORD
k.PssCaptureSnapshot.argtypes=[w.HANDLE,w.DWORD,w.DWORD,c.POINTER(w.HANDLE)];k.PssCaptureSnapshot.restype=w.DWORD
k.PssQuerySnapshot.argtypes=[w.HANDLE,c.c_int,c.c_void_p,w.DWORD];k.PssQuerySnapshot.restype=w.DWORD
k.PssFreeSnapshot.argtypes=[w.HANDLE,w.HANDLE];k.PssFreeSnapshot.restype=w.DWORD
k.ReadProcessMemory.argtypes=[w.HANDLE,c.c_void_p,c.c_void_p,c.c_size_t,c.POINTER(c.c_size_t)];k.ReadProcessMemory.restype=w.BOOL
k.K32EnumProcessModulesEx.argtypes=[w.HANDLE,c.POINTER(w.HMODULE),w.DWORD,c.POINTER(w.DWORD),w.DWORD];k.K32EnumProcessModulesEx.restype=w.BOOL
k.K32GetModuleFileNameExW.argtypes=[w.HANDLE,w.HMODULE,w.LPWSTR,w.DWORD];k.K32GetModuleFileNameExW.restype=w.DWORD
class MBI(c.Structure):
 _fields_=[('BaseAddress',c.c_void_p),('AllocationBase',c.c_void_p),('AllocationProtect',w.DWORD),('PartitionId',w.WORD),('RegionSize',c.c_size_t),('State',w.DWORD),('Protect',w.DWORD),('Type',w.DWORD)]
k.VirtualQueryEx.argtypes=[w.HANDLE,c.c_void_p,c.POINTER(MBI),c.c_size_t];k.VirtualQueryEx.restype=c.c_size_t
POLICY_PATH=os.path.join(os.path.dirname(os.path.abspath(__file__)),'sampling-policy.json')
LAST_PHASE='init'
LAST_RELEASE_ERROR=None
LAST_CLONE_RECOVERY=None
def set_phase(phase):
 global LAST_PHASE
 LAST_PHASE=phase
def _pss_error(code,label):
 try:
  e=OSError(int(code),label);e.winerror=int(code);return e
 except Exception:
  return OSError(int(code),label)
def _record_release_error(code):
 global LAST_RELEASE_ERROR
 LAST_RELEASE_ERROR={'code':int(code),'phase':LAST_PHASE}
 try:
  import capture_diagnostics as diag
  raw=diag.memory_snapshot(include_game=True, include_processes=True)
  compact={}
  system=raw.get('system') if isinstance(raw,dict) else {}
  if isinstance(system,dict):
   compact={k:system.get(k) for k in ('physical_total','physical_avail','commit_limit','commit_avail','memory_load_percent','virtual_total','virtual_avail') if k in system}
  compact.update({
   'time':time.strftime('%Y-%m-%dT%H:%M:%S%z'),
   'event':'pss_release_error','stage':'pss_release','error_kind':'pss_release_error',
   'error_code':int(code),'error_category':'pss_release',
   'error':f'PssFreeSnapshot failed with WinError {int(code)}',
   'snapshot_phase':LAST_PHASE,
  })
  diag.append_jsonl(os.path.join(os.path.dirname(os.path.abspath(__file__)),'state','capture-failures.jsonl'),compact)
 except Exception:
  pass
class SnapshotDisabledError(RuntimeError):pass
def require_pss_enabled():
 try:
  with open(POLICY_PATH,encoding='utf8') as f:policy=json.load(f)
 except (OSError,ValueError):policy={}
 if policy.get('pss_capture_enabled') is not True:
  raise SnapshotDisabledError('PSS capture is disabled because it causes game hitches. No process was opened or suspended. Use a verified non-suspending reader; do not automatically fall back to PSS.')
class Snapshot:
 reader='pss'
 def __init__(self,pid=None,manual_once=False,identity=None):
  # A manual capture may supply the current PID after a game restart; there is
  # no baked-in PID default (the server discovers it from the running game).
  self.pid=int(os.environ.get('PETITPLANET_PID', pid if pid is not None else 0));self.target=None;self.snap=w.HANDLE();self.handle=w.HANDLE();self.mine=w.HANDLE();self.clone_pid=0;self._closed=False;self._manual_once=manual_once
  self.expected_identity=identity
  self.identity=None
  self._heap_scan_cache={}
 def __enter__(self):
  # Manual and automatic captures both obey sampling-policy.json.
  require_pss_enabled()
  self._manual_once=False
  set_phase('open_target')
  self.target=k.OpenProcess(0x1480,False,self.pid)
  if not self.target:raise c.WinError(c.get_last_error())
  # Re-read identity from the actually opened process handle. If Windows
  # recycled the PID between discovery and OpenProcess, abort before taking a
  # snapshot instead of attaching to an unrelated process.
  set_phase('identity_check')
  self.identity=identity_from_handle(self.target)
  if self.expected_identity and not identity_matches(self.identity,self.expected_identity):
   k.CloseHandle(self.target);self.target=None
   raise RuntimeError('PetitPlanet process identity changed before capture; refusing to attach')
  set_phase('pss_create')
  error=k.PssCaptureSnapshot(self.target,1,0,c.byref(self.snap))
  if error:self.__exit__(None,None,None);raise _pss_error(error,'PssCaptureSnapshot')
  set_phase('pss_query')
  error=k.PssQuerySnapshot(self.snap,1,c.byref(self.handle),c.sizeof(self.handle))
  if error:self.__exit__(None,None,None);raise _pss_error(error,'PssQuerySnapshot')
  # PssFreeSnapshot can invalidate self.handle before the kernel has finished
  # reaping a long-lived VA clone. Keep our own process reference and PID
  # while the query handle is still valid, so __exit__ can finish the job.
  set_phase('pss_claim')
  if not self._claim_clone():
   error=c.get_last_error() or 6
   self.__exit__(None,None,None)
   raise OSError(error,'PssQuerySnapshot clone handle claim')
  set_phase('pss_ready')
  return self
 def _claim_clone(self):
  cur=k.GetCurrentProcess()
  if not k.DuplicateHandle(cur,self.handle,cur,c.byref(self.mine),0,False,2):
   return False
  p=int(k.GetProcessId(self.mine) or 0)
  if not p or p==self.pid:
   k.CloseHandle(self.mine);self.mine=w.HANDLE()
   return False
  self.clone_pid=p
  return True
 def _reap(self):
  # On this Windows build a VA clone held for more than about a second can
  # survive PssFreeSnapshot AND worker exit while retaining its private
  # commit. Reopen the saved PID explicitly and terminate that shadow
  # process. self.mine stays open until this finishes so the PID cannot be
  # reused by an unrelated process in between.
  global LAST_CLONE_RECOVERY
  p=int(self.clone_pid or 0)
  r={'pid':p,'ok':False,'stage':'invalid','error':0,'wait':None}
  LAST_CLONE_RECOVERY=r
  if not p or p==int(self.pid):return r
  h=k.OpenProcess(0x00100000|0x0001|0x1000,False,p)
  if not h:
   e=c.get_last_error();r.update(stage='open_failed',error=e)
   print('[pss] clone',p,'reap open failed err',e,flush=True)
   return r
  try:
   q=k.WaitForSingleObject(h,0)
   if q==0:
    r.update(ok=True,stage='already_exited',wait=q)
    return r
   if not k.TerminateProcess(h,0):
    e=c.get_last_error()
    # It may have exited between the wait above and TerminateProcess.
    if k.WaitForSingleObject(h,0)==0:
     r.update(ok=True,stage='already_exited',wait=0)
     return r
    r.update(stage='terminate_failed',error=e,wait=q)
    print('[pss] clone',p,'terminate failed err',e,flush=True)
    return r
   q=k.WaitForSingleObject(h,3000);r.update(wait=q)
   if q==0:
    r.update(ok=True,stage='terminated')
    print('[pss] clone',p,'terminated',flush=True)
   else:
    r.update(stage='wait_timeout')
    print('[pss] clone',p,'terminate wait result',q,flush=True)
   return r
  finally:k.CloseHandle(h)
 def __exit__(self,*args):
  # PssFreeSnapshot reports success but, for a clone held for several seconds,
  # may leave the zero-thread VA clone alive with GB-scale private commit.
  # Closing handles or exiting the worker alone is not a reliable reclaim.
  # Free the snapshot, then explicitly terminate the owned clone by its saved
 # PID. Clearing clone_pid makes this cleanup idempotent: callers may invoke
 # __exit__ early and then again when their context manager unwinds.
  if self._closed:return
  self._closed=True
  set_phase('pss_release')
  err=0
  try:
   if self.handle and self.handle.value:
    k.CloseHandle(self.handle)
    self.handle=w.HANDLE()
   if self.snap.value:
    err=k.PssFreeSnapshot(k.GetCurrentProcess(),self.snap)
    self.snap=w.HANDLE()
    if err:
     set_phase('pss_release_failed')
     print('Snapshot free error',err,flush=True)
     _record_release_error(err)
   if self.clone_pid:
    set_phase('pss_reap')
    r=self._reap()
    if not err:
     set_phase('pss_reaped' if r.get('ok') else 'pss_reap_failed')
   elif not err:
    set_phase('pss_released')
  finally:
   if self.mine.value:k.CloseHandle(self.mine)
   self.mine=w.HANDLE()
   self.clone_pid=0
   if self.target:k.CloseHandle(self.target)
   self.target=None
   self._heap_scan_cache={}
 def read(self,address,size):
  b=c.create_string_buffer(size);nread=c.c_size_t()
  k.ReadProcessMemory(self.handle,c.c_void_p(int(address)),b,size,c.byref(nread))
  if nread.value!=size:raise OSError(c.get_last_error(),f'Read {address:x} size {size}, got {nread.value}')
  return b.raw
 def u64(self,address):return struct.unpack('<Q',self.read(address,8))[0]
 def u32(self,address):return struct.unpack('<I',self.read(address,4))[0]
 def modules(self):
  mods=(w.HMODULE*2048)();needed=w.DWORD()
  if not k.K32EnumProcessModulesEx(self.handle,mods,c.sizeof(mods),c.byref(needed),3):raise c.WinError(c.get_last_error())
  out=[]
  for mod in mods[:needed.value//c.sizeof(w.HMODULE)]:
   text=c.create_unicode_buffer(32768);k.K32GetModuleFileNameExW(self.handle,mod,text,len(text))
   out.append(dict(base=int(mod),path=text.value))
  return out
 def regions(self):
  addr=0
  while addr<0x7fffffffffff:
   m=MBI()
   if not k.VirtualQueryEx(self.handle,c.c_void_p(addr),c.byref(m),c.sizeof(m)):break
   base=m.BaseAddress or 0;size=m.RegionSize
   if not size or base+size<=addr:break
   yield dict(base=base,size=size,state=m.State,protect=m.Protect,type=m.Type)
   addr=base+size
 def scan_heap_classes(self,class_ptrs,chunk_size=4*1024*1024,return_stats=False):
  """Single-pass scan of a frozen PSS clone for several class pointers.

  The result is cached only when every heap block was read completely; a
  partial scan is returned to the caller but never poisons later calls."""
  t0=time.perf_counter()
  unique=[]
  seen=set()
  for p in class_ptrs:
   if not p:continue
   ip=int(p)
   if ip and ip not in seen:
    seen.add(ip);unique.append(ip)
  missing=[p for p in unique if p not in self._heap_scan_cache]
  scanned=0;errors=0
  hits={p:[] for p in missing}
  if missing:
   try:import numpy as np
   except Exception:np=None
   if np is not None:
    lo_u=np.uint64(min(missing))
    hi_u=np.uint64(max(missing))
    target_arr=np.array(missing,dtype='<u8')
    single_target=missing[0] if len(missing)==1 else None
   else:
    needles=[(p,struct.pack('<Q',p)) for p in missing]
   buf=c.create_string_buffer(chunk_size)
   nread=c.c_size_t()
   for m in self.regions():
    if not (0x70000000000<=m['base']<0x80000000000):continue
    if m['state']!=0x1000 or (m['protect']&0x100):continue
    if (m['protect']&0xFF) not in (2,4,8):continue
    base,size=m['base'],m['size']
    for off in range(0,size,chunk_size):
     addr=base+off
     n=min(chunk_size,size-off)
     # Retry just this block once. Never scan stale bytes after a short read.
     for attempt in range(2):
      nread.value=0
      ok=k.ReadProcessMemory(self.handle,c.c_void_p(addr),buf,n,c.byref(nread))
      if ok and nread.value==n:break
     else:
      errors+=1
      continue
     got=nread.value
     scanned+=got
     if got<8:continue
     if np is not None:
      align=(8-(addr&7))&7
      usable=got-align
      if usable<8:continue
      words=np.frombuffer(buf,dtype='<u8',count=usable//8,offset=align)
      idxs=np.flatnonzero((words>=lo_u)&(words<=hi_u))
      if idxs.size:
       base_a=addr+align
       if single_target is not None:
        hits[single_target].extend(base_a+i*8 for i in idxs.tolist())
       else:
        vals=words[idxs]
        sub=np.flatnonzero(np.isin(vals,target_arr))
        if sub.size:
         for val,idx in zip(vals[sub].tolist(),idxs[sub].tolist()):
          hits[val].append(base_a+idx*8)
     else:
      data=buf.raw if got==chunk_size else buf.raw[:got]
      for ptr,needle in needles:
       pos=0
       target_hits=hits[ptr]
       while True:
        i=data.find(needle,pos)
        if i<0:break
        p=addr+i
        if (p&7)==0:
         target_hits.append(p)
         pos=i+8
        else:
         pos=i+(8-(p&7))
   # Incomplete hits are useful to this caller only. Let later calls retry.
   if errors:
    if not return_stats:print("heap_scan_incomplete", "failed_blocks", errors, flush=True)
   else:
    self._heap_scan_cache.update(hits)
  out={p:list(self._heap_scan_cache[p] if p in self._heap_scan_cache else hits[p]) for p in unique}
  if return_stats:
   return out,{'bytes':scanned,'errors':errors,'seconds':round(time.perf_counter()-t0,3)}
  return out
  def find_heap_class(self,class_ptr,limit=None):
   if not class_ptr:return []
   p=int(class_ptr)
   if p not in self._heap_scan_cache:
    res=self.scan_heap_classes([p])[p]
   else:
    res=self._heap_scan_cache[p]
   return list(res[:limit]) if limit is not None else list(res)


# --- PSS commit headroom, stray-clone reclamation and live-reader fallback ---
# PssCaptureSnapshot commits a second copy of the game's private pages. When
# the system commit headroom is below that, the server used to skip the whole
# capture with error 1450. The helpers below let the capture fall back to a
# non-suspending live reader instead, and first reclaim any zero-thread PSS
# clone processes that an earlier worker left behind.
PSS_COMMIT_MARGIN=int(1.5*1024**3)
_CLONE_ACCESS=0x00100000|0x0001|0x1000  # SYNCHRONIZE|TERMINATE|QUERY_LIMITED
TH32CS_SNAPPROCESS=0x00000002


class _PROCESSENTRY32W(c.Structure):
 _fields_=[('dwSize',w.DWORD),('cntUsage',w.DWORD),('th32ProcessID',w.DWORD),
           ('th32DefaultHeapID',c.c_void_p),('th32ModuleID',w.DWORD),('cntThreads',w.DWORD),
           ('th32ParentProcessID',w.DWORD),('pcPriClassBase',w.LONG),('dwFlags',w.DWORD),
           ('szExeFile',w.WCHAR*260)]


k.CreateToolhelp32Snapshot.argtypes=[w.DWORD,w.DWORD];k.CreateToolhelp32Snapshot.restype=w.HANDLE
k.Process32FirstW.argtypes=[w.HANDLE,c.POINTER(_PROCESSENTRY32W)];k.Process32FirstW.restype=w.BOOL
k.Process32NextW.argtypes=[w.HANDLE,c.POINTER(_PROCESSENTRY32W)];k.Process32NextW.restype=w.BOOL


def pss_headroom(pid=None):
 """Return {'avail','private','need','margin','insufficient'} for a PSS clone.

 Measurement failures never block the normal PSS path."""
 out={'avail':0,'private':0,'need':0,'margin':PSS_COMMIT_MARGIN,'insufficient':False}
 try:
  import capture_diagnostics as diag
  info=diag.memory_snapshot(include_game=True)
  system=info.get('system') or {}
  game=((info.get('game') or {}).get('memory') or {})
  avail=int(system.get('commit_avail') or 0)
  private=int(game.get('private_bytes') or 0)
  out.update(avail=avail,private=private)
  if not avail or not private:
   return out
  need=private+PSS_COMMIT_MARGIN
  out['need']=need
  out['insufficient']=avail<need
  return out
 except Exception as exc:
  out['error']=f'{type(exc).__name__}: {exc}'
  return out


def _list_processes():
 rows=[]
 snap=k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0)
 if not snap or snap in (-1,0xFFFFFFFFFFFFFFFF):return rows
 try:
  entry=_PROCESSENTRY32W();entry.dwSize=c.sizeof(entry)
  ok=k.Process32FirstW(snap,c.byref(entry))
  while ok:
   rows.append({'pid':int(entry.th32ProcessID or 0),'threads':int(entry.cntThreads or 0),
                'parent':int(entry.th32ParentProcessID or 0),'name':str(entry.szExeFile or '').lower()})
   ok=k.Process32NextW(snap,c.byref(entry))
 finally:
  k.CloseHandle(snap)
 return rows


def reclaim_stray_clones(game_pid=None,log=None):
 """Terminate zero-thread PetitPlanet.exe processes left by earlier PSS clones.

 A PSS VA clone is a process copy with no threads. Real game processes always
 have threads, and the current game PID is never touched."""
 out={'found':0,'terminated':[],'failed':[]}
 game_pid=int(game_pid or 0);self_pid=os.getpid()
 try:
  rows=_list_processes()
 except Exception as exc:
  out['failed'].append({'stage':'enum','error':f'{type(exc).__name__}: {exc}'})
  return out
 for row in rows:
  if row['name']!='petitplanet.exe' or row['threads']!=0:continue
  pid=row['pid']
  if not pid or pid in (game_pid,self_pid):continue
  out['found']+=1
  h=k.OpenProcess(_CLONE_ACCESS,False,pid)
  if not h:
   out['failed'].append({'pid':pid,'stage':'open','error':c.get_last_error()})
   continue
  try:
   if k.WaitForSingleObject(h,0)==0:
    out['terminated'].append(pid)
    continue
   if not k.TerminateProcess(h,0):
    out['failed'].append({'pid':pid,'stage':'terminate','error':c.get_last_error()})
    continue
   k.WaitForSingleObject(h,3000)
   out['terminated'].append(pid)
  finally:
   k.CloseHandle(h)
 if out['terminated'] and log:
  try:log('[pss] reclaimed stray clone processes: %s'%','.join(str(p) for p in out['terminated']))
  except Exception:pass
 return out


class DirectSnapshot(Snapshot):
 """Live reader used when there is not enough commit for a PSS VA clone.

 It opens the game for VM_READ/QUERY without suspending or cloning it and
 exposes the same read/scan interface as Snapshot. There is no snapshot object
 and no clone process to free."""
 reader='direct'
 def __enter__(self):
  require_pss_enabled()
  self._manual_once=False
  set_phase('direct_open_target')
  self.target=k.OpenProcess(0x1410,False,self.pid)
  if not self.target:raise c.WinError(c.get_last_error())
  set_phase('direct_identity_check')
  try:
   self.identity=identity_from_handle(self.target)
   if self.expected_identity and not identity_matches(self.identity,self.expected_identity):
    raise RuntimeError('PetitPlanet process identity changed before capture; refusing to attach')
  except Exception:
   k.CloseHandle(self.target);self.target=None;self._closed=True
   raise
  self.handle=self.target
  set_phase('direct_ready')
  return self
 def __exit__(self,*args):
  if self._closed:return
  self._closed=True
  set_phase('direct_release')
  try:
   if self.target:k.CloseHandle(self.target);self.target=None
   self.handle=w.HANDLE()
  finally:
   self._heap_scan_cache={}


def _gb(value):return value/float(1024**3)


def choose_snapshot_class(pid=None,reader=None,log=None):
 """Pick Snapshot (PSS) or DirectSnapshot (live) for the current commit state."""
 emit=log or (lambda msg:print(msg,flush=True))
 forced=str(reader or os.environ.get('RADAR_SNAPSHOT_READER') or '').strip().lower()
 if forced=='direct':
  emit('[pss] reader=direct (requested)')
  return DirectSnapshot
 if forced!='pss':
  head=pss_headroom(pid)
  if head.get('insufficient'):
   emit('[pss] PSS commit headroom low: avail %.2f GB < need %.2f GB (game private %.2f GB)'
        %(_gb(head['avail']),_gb(head['need']),_gb(head['private'])))
   try:
    swept=reclaim_stray_clones(pid,log=emit)
   except Exception as exc:
    swept={'terminated':[],'failed':[{'stage':'exception','error':f'{type(exc).__name__}: {exc}'}]}
   if swept.get('terminated'):
    head=pss_headroom(pid)
   if head.get('insufficient'):
    emit('[pss] reader=direct (avail %.2f GB < need %.2f GB)'
         %(_gb(head['avail']),_gb(head['need'])))
    return DirectSnapshot
 return Snapshot
