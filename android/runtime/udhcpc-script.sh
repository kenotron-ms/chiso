#!/bin/sh
# busybox udhcpc supplies interface, ip, mask/subnet, router and dns.
# shellcheck disable=SC2154
set -eu
case "$1" in
    bound|renew)
        ip addr flush dev "$interface"
        ip addr add "$ip/${mask:-${subnet:-24}}" dev "$interface"
        ip link set "$interface" up
        ip route replace default via "${router%% *}" dev "$interface"
        : > /etc/resolv.conf
        for server in ${dns:-1.1.1.1}; do printf 'nameserver %s\n' "$server" >> /etc/resolv.conf; done
        ;;
esac
