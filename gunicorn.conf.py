"""Gunicorn configuration compatible with Flask-SocketIO threading + simple-websocket."""

import os

bind = f"0.0.0.0:{os.environ.get('PORT', '5000')}"
workers = 1
worker_class = "gthread"
threads = int(os.environ.get("GUNICORN_THREADS", "8"))
timeout = 120
keepalive = 5
accesslog = "-"
errorlog = "-"
