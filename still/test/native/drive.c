// One photo goes through the reader. check.mjs beside this file builds it together with the core, in a way that ends the program as soon
// as an index leaves its table, and gives it photos of the reader's tests.
//
//   drive photo [content]
//
// photo: one line of text, then the bytes as the reader takes them:
//   rgba WIDTH HEIGHT STRIDE                                for lux_add
//   planes WIDTH HEIGHT Y STRIDE CB CR CSTRIDE CSTEP FLAGS  for lux_add_planes; Y, CB and CR say where the brightness, the first Cb and
//                                                           the first Cr are, in bytes from the first one
// content: what the picture holds. Without it the photo only has to go through.
//
// Ends with 0 when nothing is wrong, with 1 when the content did not come out or is not the same, with 2 when a file is not what it says.
#include "lux.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint8_t *rest(FILE *f, long *size) {  // what is left of a file
  long at = ftell(f);
  if (at < 0 || fseek(f, 0, SEEK_END)) return NULL;
  *size = ftell(f) - at;
  uint8_t *bytes = *size > 0 ? malloc((size_t)*size) : NULL;
  if (!bytes || fseek(f, at, SEEK_SET) || fread(bytes, 1, (size_t)*size, f) != (size_t)*size) return NULL;
  return bytes;
}
// whether a plane lies within the bytes: `rows` of `count` values, `step` bytes from one value to the next
static int isInside(long size, long first, long rows, long stride, long count, long step) {
  return first >= 0 && rows > 0 && stride > 0 && count > 0 && step > 0 && first + (rows - 1) * stride + (count - 1) * step < size;
}

int main(int argc, char **argv) {
  FILE *f = argc > 1 ? fopen(argv[1], "rb") : NULL;
  char line[160], kind[8] = "";
  int n[9];
  long size;
  if (!f || !fgets(line, sizeof line, f)) return 2;
  int numbers = sscanf(line, "%7s %d %d %d %d %d %d %d %d %d", kind, n, n + 1, n + 2, n + 3, n + 4, n + 5, n + 6, n + 7, n + 8) - 1;
  const uint8_t *p = rest(f, &size);
  if (!p) return 2;
  fclose(f);
  lux_reset();
  int state;
  if (!strcmp(kind, "rgba") && numbers == 3 && isInside(size, 0, n[1], n[2], 4 * (long)n[0], 1)) {
    state = lux_add(p, n[0], n[1], n[2]);
  } else if (!strcmp(kind, "planes") && numbers == 9 && isInside(size, n[2], n[1], n[3], n[0], 1) &&
             isInside(size, n[4], n[1] / 2, n[6], n[0] / 2, n[7]) && isInside(size, n[5], n[1] / 2, n[6], n[0] / 2, n[7])) {
    state = lux_add_planes(p + n[2], n[0], n[1], n[3], p + n[4], p + n[5], n[6], n[7], n[8]);
  } else {
    return 2;
  }
  int isRead = lux_solve(4);  // as for a photo after which no other follows
  const float *info = lux_info();
  printf("state %d, %s, %.2f of %.2f bits per module\n", state, isRead ? "read" : "not read", info[LUX_BITS], info[LUX_NEED]);
  if (argc < 3) return 0;
  f = fopen(argv[2], "rb");
  const uint8_t *content = f ? rest(f, &size) : NULL;
  if (!content) return 2;
  if (isRead && size == lux_class_bytes((int)info[LUX_CLASS]) && !memcmp(lux_payload(), content, (size_t)size)) return 0;
  printf("%s\n", isRead ? "but the content is wrong" : "the content did not come out");
  return 1;
}
