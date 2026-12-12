#!/usr/bin/python3
"""Private AVF HTTP transport and PID-1 shutdown, reached through the VM handle."""
import os
import signal
import socket
import threading


def relay(connection):
    try:
        with connection, socket.create_connection(("127.0.0.1", 8313), timeout=3) as backend:
            backend.settimeout(None)

            def copy(source, target):
                try:
                    while data := source.recv(65536):
                        target.sendall(data)
                except OSError:
                    pass
                finally:
                    try:
                        target.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass

            writer = threading.Thread(target=copy, args=(connection, backend), daemon=True)
            writer.start()
            copy(backend, connection)
    except OSError:
        connection.close()


def serve(port, handler):
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as listener:
        listener.bind((socket.VMADDR_CID_ANY, port))
        listener.listen(48)
        while True:
            connection, _ = listener.accept()
            threading.Thread(target=handler, args=(connection,), daemon=True).start()


def control(connection):
    with connection:
        connection.settimeout(3)
        if connection.recv(64).strip() == b"STOP":
            os.kill(1, signal.SIGTERM)


threading.Thread(target=serve, args=(8315, control), daemon=True).start()
serve(8313, relay)
