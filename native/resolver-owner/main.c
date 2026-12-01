#include <arpa/inet.h>
#include <errno.h>
#include <libproc.h>
#include <stdint.h>
#include <string.h>
#include <sys/proc_info.h>
#include <unistd.h>

static int process(int pid, struct proc_bsdinfo *info) {
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info, sizeof(*info)) == sizeof(*info);
}

uint64_t started(int pid) {
    struct proc_bsdinfo info;
    if (!process(pid, &info)) return 0;
    return info.pbi_start_tvsec * 1000000 + info.pbi_start_tvusec;
}

static int same_tree(int pid, int root, uint64_t root_birth) {
    for (int n = 0; pid > 1 && n < 64; n++) {
        struct proc_bsdinfo info;
        if (!process(pid, &info)) return 0;
        if (pid == root) return started(root) == root_birth;
        pid = info.pbi_ppid;
    }
    return 0;
}


int attribute(uint32_t client, uint16_t cp, uint32_t listener, uint16_t lp,
              int root, uint64_t root_birth, int *owner, int *unreadable) {
    pid_t pids[4096];
    int count = proc_listpids(PROC_UID_ONLY, getuid(), pids, sizeof(pids));
    *owner = 0;
    *unreadable = 0;
    if (count <= 0 || count >= (int)sizeof(pids)) return -1;
    uint64_t birth = 0;
    for (int i = 0; i < count / (int)sizeof(pid_t); i++) {
        int pid = pids[i];
        if (pid <= 0) continue;
        uint64_t before = started(pid);
        struct proc_fdinfo fds[4096];
        int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, sizeof(fds));
        if (bytes < 0 || bytes >= (int)sizeof(fds) || (!bytes && before && started(pid))) {
            (*unreadable)++;
            continue;
        }
        for (int j = 0; j < bytes / (int)sizeof(struct proc_fdinfo); j++) {
            if (fds[j].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
            struct socket_fdinfo fd;
            if (proc_pidfdinfo(pid, fds[j].proc_fd, PROC_PIDFDSOCKETINFO, &fd, sizeof(fd)) != sizeof(fd))
                continue;
            struct socket_info *s = &fd.psi;
            if (s->soi_family != AF_INET || s->soi_kind != SOCKINFO_TCP) continue;
            struct in_sockinfo *t = &s->soi_proto.pri_tcp.tcpsi_ini;
            if (ntohl(t->insi_laddr.ina_46.i46a_addr4.s_addr) != client ||
                ntohl(t->insi_faddr.ina_46.i46a_addr4.s_addr) != listener ||
                ntohs((uint16_t)t->insi_lport) != cp || ntohs((uint16_t)t->insi_fport) != lp)
                continue;
            if (!before || started(pid) != before) return -2;
            if (*owner && *owner != pid) return -3;
            *owner = pid;
            birth = before;
        }
    }
    if (!*owner) return 0;
    if (started(*owner) != birth) return -2;
    int matches = root_birth && same_tree(*owner, root, root_birth);
    if (started(*owner) != birth || (matches && started(root) != root_birth)) return -2;
    return matches ? 1 : 2;
}

#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc == 3 && !strcmp(argv[1], "birth")) {
        uint64_t birth = started(atoi(argv[2]));
        if (!birth) return 1;
        printf("%llu\n", (unsigned long long)birth);
        return 0;
    }
    if (argc != 6 || strcmp(argv[1], "check")) return 2;
    int owner, unreadable;
    int result = attribute(0x7f000001, atoi(argv[2]), 0x7f000001, atoi(argv[3]),
        atoi(argv[4]), strtoull(argv[5], NULL, 10), &owner, &unreadable);
    return result == 1 && !unreadable ? 0 : 1;
}
