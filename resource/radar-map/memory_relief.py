"""Pre-snapshot Windows memory relief.

Implements the same set of OS memory-list / cache operations that Mem Reduct's
default cleanup mask performs, using documented Windows APIs directly (no Mem
Reduct code is included or required):

  * Working set                 MemoryEmptyWorkingSets
  * System file cache           SystemFileCacheInformationEx
  * Modified file cache         flush mounted volume caches
  * Standby list (priority 0)   MemoryPurgeLowPriorityStandbyList
  * Registry cache (8.1+)       SystemRegistryReconciliationInformation
  * Combine memory lists (10+)  SystemCombinePhysicalMemoryInformation

Deliberately excluded, matching the user's Mem Reduct selection: the full
modified page list and the full standby list. These operations only ask
Windows to trim caches/lists; they never read or modify game memory.
"""
import ctypes
import os
import threading
import time
from ctypes import wintypes as w

DEFAULT_MASK = 0xE7  # working set | file cache | standby-0 | registry | combine | modified file cache
MASK_WORKINGSET = 0x01
MASK_SYSTEMFILECACHE = 0x02
MASK_STANDBYPRIORITY0LIST = 0x04
MASK_STANDBYLIST = 0x08
MASK_MODIFIEDLIST = 0x10
MASK_COMBINEMEMORYLISTS = 0x20
MASK_REGISTRYCACHE = 0x40
MASK_MODIFIEDFILECACHE = 0x80

SYSTEM_MEMORY_LIST_INFORMATION = 80
SYSTEM_FILECACHE_INFORMATION_EX = 81
SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION = 130
SYSTEM_REGISTRY_RECONCILIATION_INFORMATION = 155
MEMORY_EMPTY_WORKING_SETS = 2
MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST = 5
SIZE_T_MAX = (1 << (ctypes.sizeof(ctypes.c_void_p) * 8)) - 1

_lock = threading.Lock()
_last_run = 0.0
_last_result = None


class SYSTEM_FILECACHE_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("CurrentSize", ctypes.c_size_t),
        ("PeakSize", ctypes.c_size_t),
        ("PageFaultCount", w.ULONG),
        ("MinimumWorkingSet", ctypes.c_size_t),
        ("MaximumWorkingSet", ctypes.c_size_t),
        ("CurrentSizeIncludingTransitionInPages", ctypes.c_size_t),
        ("PeakSizeIncludingTransitionInPages", ctypes.c_size_t),
        ("TransitionRePurposeCount", w.ULONG),
        ("Flags", w.ULONG),
    ]


class MEMORY_COMBINE_INFORMATION_EX(ctypes.Structure):
    _fields_ = [
        ("Handle", w.HANDLE),
        ("PagesCombined", ctypes.c_size_t),
        ("Flags", w.ULONG),
    ]


class LUID(ctypes.Structure):
    _fields_ = [("LowPart", w.DWORD), ("HighPart", w.LONG)]


class LUID_AND_ATTRIBUTES(ctypes.Structure):
    _fields_ = [("Luid", LUID), ("Attributes", w.DWORD)]


class TOKEN_PRIVILEGES(ctypes.Structure):
    _fields_ = [("PrivilegeCount", w.DWORD), ("Privileges", LUID_AND_ATTRIBUTES * 1)]


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", w.DWORD),
        ("dwMemoryLoad", w.DWORD),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


def _memory_status():
    m = MEMORYSTATUSEX()
    m.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
        return {}
    return {
        "physical_avail": int(m.ullAvailPhys),
        "commit_avail": int(m.ullAvailPageFile),
        "memory_load": int(m.dwMemoryLoad),
    }


def is_elevated():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _enable_privilege(name):
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = w.HANDLE
    kernel32.CloseHandle.argtypes = [w.HANDLE]
    kernel32.CloseHandle.restype = w.BOOL
    advapi32.OpenProcessToken.argtypes = [w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
    advapi32.OpenProcessToken.restype = w.BOOL
    advapi32.LookupPrivilegeValueW.argtypes = [w.LPCWSTR, w.LPCWSTR, ctypes.POINTER(LUID)]
    advapi32.LookupPrivilegeValueW.restype = w.BOOL
    advapi32.AdjustTokenPrivileges.argtypes = [
        w.HANDLE, w.BOOL, ctypes.POINTER(TOKEN_PRIVILEGES), w.DWORD,
        ctypes.c_void_p, ctypes.c_void_p,
    ]
    advapi32.AdjustTokenPrivileges.restype = w.BOOL
    token = w.HANDLE()
    if not advapi32.OpenProcessToken(kernel32.GetCurrentProcess(), 0x0028, ctypes.byref(token)):
        return False, "OpenProcessToken failed"
    try:
        luid = LUID()
        if not advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(luid)):
            return False, "LookupPrivilegeValue failed"
        tp = TOKEN_PRIVILEGES()
        tp.PrivilegeCount = 1
        tp.Privileges[0].Luid = luid
        tp.Privileges[0].Attributes = 0x00000002  # SE_PRIVILEGE_ENABLED
        ok = advapi32.AdjustTokenPrivileges(token, False, ctypes.byref(tp), ctypes.sizeof(tp), None, None)
        err = ctypes.get_last_error()
        if not ok or err == 1300:  # ERROR_NOT_ALL_ASSIGNED
            return False, "privilege not held (%d)" % err
        return True, ""
    finally:
        kernel32.CloseHandle(token)


def _nt_set_info(ntdll, info_class, buf, size):
    status = ntdll.NtSetSystemInformation(w.ULONG(info_class), buf, w.ULONG(size))
    if status >= 0:
        return True, 0, ""
    try:
        code = int(ntdll.RtlNtStatusToDosError(ctypes.c_long(status)))
    except Exception:
        code = 0
    return False, int(status), "NTSTATUS 0x%08X (WinError %d)" % (status & 0xFFFFFFFF, code)


def _flush_volume_caches(kernel32):
    """Flush mounted volume caches (modified file cache)."""
    kernel32.FindFirstVolumeW.argtypes = [w.LPWSTR, w.DWORD]
    kernel32.FindFirstVolumeW.restype = w.HANDLE
    kernel32.FindNextVolumeW.argtypes = [w.HANDLE, w.LPWSTR, w.DWORD]
    kernel32.FindNextVolumeW.restype = w.BOOL
    kernel32.FindVolumeClose.argtypes = [w.HANDLE]
    kernel32.FindVolumeClose.restype = w.BOOL
    kernel32.CreateFileW.argtypes = [
        w.LPCWSTR, w.DWORD, w.DWORD, ctypes.c_void_p, w.DWORD, w.DWORD, w.HANDLE,
    ]
    kernel32.CreateFileW.restype = w.HANDLE
    kernel32.FlushFileBuffers.argtypes = [w.HANDLE]
    kernel32.FlushFileBuffers.restype = w.BOOL
    kernel32.CloseHandle.argtypes = [w.HANDLE]
    kernel32.CloseHandle.restype = w.BOOL
    invalid = ctypes.c_void_p(-1).value
    buf = ctypes.create_unicode_buffer(1024)
    handle = kernel32.FindFirstVolumeW(buf, len(buf))
    if not handle or handle == invalid:
        return 0, 0, "no mounted volumes"
    flushed = failed = 0
    try:
        while True:
            path = buf.value
            if path:
                h = kernel32.CreateFileW(path, 0x80000000 | 0x40000000, 3, None, 3, 0, None)
                if h and h != invalid:
                    try:
                        if kernel32.FlushFileBuffers(h):
                            flushed += 1
                        else:
                            failed += 1
                    finally:
                        kernel32.CloseHandle(h)
                else:
                    failed += 1
            if not kernel32.FindNextVolumeW(handle, buf, len(buf)):
                break
    finally:
        kernel32.FindVolumeClose(handle)
    if flushed:
        return flushed, failed, ""
    return 0, failed, "could not flush any volume cache"


def _summarize(before, after):
    def delta(key):
        if not before or not after:
            return 0
        return max(0, int(after.get(key, 0)) - int(before.get(key, 0)))
    return {
        "commit_avail_before": int(before.get("commit_avail", 0)) if before else 0,
        "commit_avail_after": int(after.get("commit_avail", 0)) if after else 0,
        "physical_avail_before": int(before.get("physical_avail", 0)) if before else 0,
        "physical_avail_after": int(after.get("physical_avail", 0)) if after else 0,
        "freed_commit": delta("commit_avail"),
        "freed_physical": delta("physical_avail"),
    }


def run_cleanup(mask=DEFAULT_MASK, reason="", logger=None, force=True):
    """Run the selected memory relief steps once. Safe to call from a request or
    the capture gate; returns a structured report."""
    global _last_run, _last_result
    if os.name != "nt":
        return {"ok": False, "ran": False, "error": "Windows only", "steps": []}
    log = logger or (lambda *_a, **_k: None)
    with _lock:
        now = time.time()
        if not force and now - _last_run < 45.0:
            return {"ok": False, "ran": False, "skipped": "cooldown", "steps": [],
                    "since_last": round(now - _last_run, 1)}
        before = _memory_status()
        result = {
            "ok": False, "ran": True, "reason": reason, "mask": int(mask),
            "elevated": is_elevated(), "before": before, "after": {},
            "steps": [], "started_at": now,
        }
        if not result["elevated"]:
            result["error"] = "需要管理员权限才能释放系统内存"
            result["duration_ms"] = 0
            result["after"] = before
            result.update(_summarize(before, before))
            _last_run = now
            _last_result = result
            log("[memory] relief skipped: not elevated")
            return result
        ntdll = ctypes.WinDLL("ntdll", use_last_error=True)
        ntdll.NtSetSystemInformation.argtypes = [w.ULONG, ctypes.c_void_p, w.ULONG]
        ntdll.NtSetSystemInformation.restype = ctypes.c_long
        ntdll.RtlNtStatusToDosError.argtypes = [ctypes.c_long]
        ntdll.RtlNtStatusToDosError.restype = w.ULONG
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        for priv in ("SeProfileSingleProcessPrivilege", "SeIncreaseQuotaPrivilege"):
            _enable_privilege(priv)

        def add_step(name, ok, detail=""):
            result["steps"].append({"name": name, "ok": bool(ok), "detail": detail})

        if mask & MASK_WORKINGSET:
            cmd = w.ULONG(MEMORY_EMPTY_WORKING_SETS)
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_MEMORY_LIST_INFORMATION, ctypes.byref(cmd), ctypes.sizeof(cmd))
            add_step("working_set", ok, detail)

        if mask & MASK_SYSTEMFILECACHE:
            sfci = SYSTEM_FILECACHE_INFORMATION()
            sfci.MinimumWorkingSet = SIZE_T_MAX
            sfci.MaximumWorkingSet = SIZE_T_MAX
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_FILECACHE_INFORMATION_EX, ctypes.byref(sfci), ctypes.sizeof(sfci))
            add_step("system_file_cache", ok, detail)

        if mask & MASK_MODIFIEDFILECACHE:
            flushed, failed, detail = _flush_volume_caches(kernel32)
            add_step("modified_file_cache", flushed > 0,
                     detail or ("flushed %d volume(s)%s" % (
                         flushed, (", failed %d" % failed) if failed else "")))

        if mask & MASK_MODIFIEDLIST:
            cmd = w.ULONG(3)  # MemoryFlushModifiedList
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_MEMORY_LIST_INFORMATION, ctypes.byref(cmd), ctypes.sizeof(cmd))
            add_step("modified_page_list", ok, detail)

        if mask & MASK_STANDBYLIST:
            cmd = w.ULONG(4)  # MemoryPurgeStandbyList
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_MEMORY_LIST_INFORMATION, ctypes.byref(cmd), ctypes.sizeof(cmd))
            add_step("standby_list", ok, detail)

        if mask & MASK_STANDBYPRIORITY0LIST:
            cmd = w.ULONG(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST)
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_MEMORY_LIST_INFORMATION, ctypes.byref(cmd), ctypes.sizeof(cmd))
            add_step("standby_list_priority0", ok, detail)

        if mask & MASK_REGISTRYCACHE:
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_REGISTRY_RECONCILIATION_INFORMATION, None, 0)
            add_step("registry_cache", ok, detail)

        if mask & MASK_COMBINEMEMORYLISTS:
            combine = MEMORY_COMBINE_INFORMATION_EX()
            ok, _status, detail = _nt_set_info(
                ntdll, SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION,
                ctypes.byref(combine), ctypes.sizeof(combine))
            add_step("combine_memory_lists", ok, detail)

        time.sleep(0.35)
        after = _memory_status()
        result["after"] = after
        result.update(_summarize(before, after))
        result["ok"] = any(s["ok"] for s in result["steps"])
        if not result["ok"]:
            result["error"] = "所有内存释放操作均失败（可能需要管理员权限）"
        result["duration_ms"] = int((time.time() - now) * 1000)
        _last_run = time.time()
        _last_result = result
        log("[memory] relief mask=0x%02x ok=%s freed_commit=%.2fGB freed_phys=%.2fGB steps=%s" % (
            int(mask), result["ok"], result["freed_commit"] / (1024 ** 3),
            result["freed_physical"] / (1024 ** 3),
            ",".join("%s:%s" % (s["name"], "ok" if s["ok"] else "fail") for s in result["steps"])))
        return result


def maybe_cleanup(reason="", min_interval=45.0, logger=None):
    """Run cleanup unless it ran recently. Returns the result (with ran=False on
    cooldown)."""
    global _last_run
    if time.time() - _last_run < float(min_interval):
        return {"ok": False, "ran": False, "skipped": "cooldown",
                "since_last": round(time.time() - _last_run, 1)}
    return run_cleanup(reason=reason, logger=logger, force=False)


def last_result():
    return _last_result
