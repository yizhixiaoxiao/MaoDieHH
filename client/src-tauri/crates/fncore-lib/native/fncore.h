#pragma once

#ifdef __cplusplus
extern "C" {
#endif

#ifdef _WIN32
int fn_start(const wchar_t* base_dir, const wchar_t* data_dir, unsigned short web_port, bool no_web);
#else
int fn_start_utf8(const char* base_dir, const char* data_dir, unsigned short web_port, bool no_web);
#endif
int fn_stop(void);

#ifdef __cplusplus
}
#endif
