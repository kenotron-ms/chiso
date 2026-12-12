#!/bin/bash
# PID 1 on either AVF or UML. The data disk is shared; it is never booted twice.
set -eu
export PATH=/opt/chiso/runtime/bin:/home/chiso/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mountpoint -q /dev || mount -t devtmpfs devtmpfs /dev
mkdir -p /dev/pts /run /tmp
mount -t devpts devpts /dev/pts
mount -t tmpfs -o mode=755 tmpfs /run
mount -t tmpfs -o mode=1777 tmpfs /tmp
mkdir -p /run/chiso
chown chiso:chiso /run/chiso
export HOME=/home/chiso SHELL=/bin/bash XDG_RUNTIME_DIR=/run/chiso
export USER=chiso LOGNAME=chiso CHISO_DISABLE_UPDATE_CHECK=1
export CHISO_SDK_CHAT_SIDECAR=/opt/chiso/runtime/sdk-chat/sidecar.mjs
export GOMAXPROCS=2 MAKEFLAGS=-j2
server_pid=
unified_pid=
shutdown_guest() {
    trap - EXIT INT TERM
    if [ -n "$server_pid" ]; then
        kill -TERM "$server_pid" 2>/dev/null || true
    fi
    if [ -n "$unified_pid" ]; then
        kill -TERM "$unified_pid" 2>/dev/null || true
    fi
    if [ -n "$server_pid" ]; then
        wait "$server_pid" 2>/dev/null || true
    fi
    if [ -n "$unified_pid" ]; then
        wait "$unified_pid" 2>/dev/null || true
    fi
    sync
    /bin/busybox poweroff -f
}
trap shutdown_guest EXIT INT TERM
ip link set lo up
printf '127.0.0.1 localhost chiso-phone\n::1 localhost ip6-localhost\n' > /etc/hosts
hostname chiso-phone
printf '0\n' > /proc/sys/kernel/ctrl-alt-del
if [ "${CHISO_BACKEND:-uml}" = avf ]; then
    # crosvm does not provide an RTC; seed time before HTTPS or package downloads.
    date -s "@${CHISO_EPOCH:?Missing host epoch}"
    python3 /opt/chiso/runtime/vsock-service.py &
    ip link set eth0 up
    /bin/busybox udhcpc -i eth0 -n -q -t 5 -T 2 -s /opt/chiso/runtime/udhcpc-script
    address=127.0.0.1:8313
else
    ip link set vec0 up
    ip addr add 10.0.2.15/24 dev vec0
    ip route add default via 10.0.2.2
    printf 'nameserver 1.1.1.1\n' > /etc/resolv.conf
    address=0.0.0.0:8313
fi
cd /home/chiso/projects
setpriv --reuid=chiso --regid=chiso --init-groups python3 /opt/chiso/runtime/unified-supervisor.py &
unified_pid=$!
setpriv --reuid=chiso --regid=chiso --init-groups chiso serve --addr "$address" --no-auth \
    --behind-reverse-proxy --public-origin https://localhost:8314 &
server_pid=$!
echo "CHISO_LINUX_BOOTED: ${CHISO_BACKEND:-uml}, Chiso is starting on $address."
while kill -0 "$server_pid" 2>/dev/null; do sleep 1; done
