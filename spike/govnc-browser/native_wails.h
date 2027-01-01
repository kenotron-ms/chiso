#include <stdint.h>
void wkCreate(void* window, const char* url, int experimental);
void wkCommand(uint64_t request, const char* method, const char* params);
void wkSnapshot(uint64_t request);
void wkSelect(int peer);
void wkStreaming(int enabled);
void wkClose(void);
