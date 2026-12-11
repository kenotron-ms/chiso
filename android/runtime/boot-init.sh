#!/bin/busybox sh
# APK-owned early boot: mount the existing Linux disk and current application.
set -eu
/bin/busybox mount -t proc proc /proc
/bin/busybox mount -t sysfs sysfs /sys
/bin/busybox mount -t devtmpfs devtmpfs /dev
if /bin/busybox grep -q 'chiso.backend=avf' /proc/cmdline; then
    export CHISO_BACKEND=avf
    data=/dev/vda
    application=/dev/vdb
else
    export CHISO_BACKEND=uml
    data=/dev/ubda
    application=/dev/ubdb
fi
/bin/busybox mount -t ext4 "$data" /newroot
/bin/busybox mkdir -p /newroot/opt/chiso/runtime
# The same verified read-only software disk works with both AVF and UML.
/bin/busybox mount -t ext4 -o ro "$application" /newroot/opt/chiso/runtime
test -x /newroot/opt/chiso/runtime/bin/chiso
test -x /newroot/opt/chiso/runtime/guest-init
# Overlay the executable without replacing the disk's original bytes. Old APKs
# can still boot their original application if a downgrade is ever needed.
if ! test -e /newroot/usr/local/bin/chiso; then
    /bin/busybox touch /newroot/usr/local/bin/chiso
fi
/bin/busybox mount --bind /newroot/opt/chiso/runtime/bin/chiso /newroot/usr/local/bin/chiso
/bin/busybox mount --move /dev /newroot/dev
/bin/busybox umount /sys
/bin/busybox umount /proc
echo 'CHISO_APPLICATION: mounted current APK application; persistent disk retained.'
exec /bin/busybox switch_root /newroot /opt/chiso/runtime/guest-init
