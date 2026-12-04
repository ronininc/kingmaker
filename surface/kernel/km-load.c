// km-load.c — loader + self-proof for km_observe.bpf.o (libbpf).
//
// Loads the observation program, attaches both tracepoints, takes a baseline,
// generates real activity in-process (execs + a connect() syscall), re-reads
// the counters, and prints one JSON verdict line. Exit 0 only if the execve
// counter moved — the proof asserts on the kernel's own numbers, not on the
// loader's say-so. Nothing is pinned; the programs detach when this process
// exits. Root (CAP_BPF) is required to load — the loader says so plainly
// when the kernel refuses.

#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <bpf/libbpf.h>
#include <bpf/bpf.h>

static int read_counter(int map_fd, __u32 slot, __u64 *out) {
    return bpf_map_lookup_elem(map_fd, &slot, out);
}

static void spawn_true(void) {
    pid_t pid = fork();
    if (pid == 0) { execl("/bin/true", "true", (char *)NULL); _exit(127); }
    int st; while (waitpid(pid, &st, 0) < 0 && errno == EINTR) {}
}

static void try_connect(void) {
    int s = socket(AF_INET, SOCK_STREAM, 0);
    if (s < 0) return;
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(9);            // discard port on loopback: refused fast,
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);  // but the syscall is real
    (void)connect(s, (struct sockaddr *)&addr, sizeof(addr));
    close(s);
}

int main(int argc, char **argv) {
    const char *obj_path = argc > 1 ? argv[1] : "km_observe.bpf.o";
    libbpf_set_print(NULL); // keep stdout a clean JSON channel; errors go to stderr

    struct bpf_object *obj = bpf_object__open_file(obj_path, NULL);
    if (!obj) {
        fprintf(stderr, "open %s failed\n", obj_path);
        printf("{\"ok\":false,\"stage\":\"open\",\"error\":\"%s\"}\n", strerror(errno));
        return 2;
    }
    int rc = bpf_object__load(obj);
    if (rc) {
        printf("{\"ok\":false,\"stage\":\"load\",\"errno\":%d,\"error\":\"%s\"}\n",
               -rc, strerror(-rc));
        return 2;
    }
    struct bpf_map *map = bpf_object__find_map_by_name(obj, "km_counters");
    struct bpf_program *p_exec = bpf_object__find_program_by_name(obj, "km_count_execve");
    struct bpf_program *p_conn = bpf_object__find_program_by_name(obj, "km_count_connect");
    if (!map || !p_exec || !p_conn) {
        printf("{\"ok\":false,\"stage\":\"find\",\"error\":\"map or program missing in object\"}\n");
        return 2;
    }
    struct bpf_link *l1 = bpf_program__attach_tracepoint(p_exec, "syscalls", "sys_enter_execve");
    if (!l1) {
        printf("{\"ok\":false,\"stage\":\"attach_execve\",\"errno\":%d,\"error\":\"%s\"}\n", errno, strerror(errno));
        return 2;
    }
    struct bpf_link *l2 = bpf_program__attach_tracepoint(p_conn, "syscalls", "sys_enter_connect");
    if (!l2) {
        printf("{\"ok\":false,\"stage\":\"attach_connect\",\"errno\":%d,\"error\":\"%s\"}\n", errno, strerror(errno));
        return 2;
    }
    int map_fd = bpf_map__fd(map);
    __u64 exec0 = 0, conn0 = 0, exec1 = 0, conn1 = 0;
    read_counter(map_fd, 0, &exec0);
    read_counter(map_fd, 1, &conn0);

    for (int i = 0; i < 5; i++) spawn_true();
    for (int i = 0; i < 3; i++) try_connect();
    usleep(100 * 1000);

    read_counter(map_fd, 0, &exec1);
    read_counter(map_fd, 1, &conn1);
    int ok = (exec1 > exec0) && (conn1 > conn0);
    printf("{\"ok\":%s,\"execveBefore\":%llu,\"execveAfter\":%llu,\"connectBefore\":%llu,\"connectAfter\":%llu}\n",
           ok ? "true" : "false",
           (unsigned long long)exec0, (unsigned long long)exec1,
           (unsigned long long)conn0, (unsigned long long)conn1);

    bpf_link__destroy(l2);
    bpf_link__destroy(l1);
    bpf_object__close(obj);
    return ok ? 0 : 1;
}
