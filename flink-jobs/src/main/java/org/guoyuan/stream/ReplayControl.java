package org.guoyuan.stream;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

/** Starts one replay on demand. An interrupted run resumes from its Kafka tail. */
final class ReplayControl {
    private enum Phase { READY, RUNNING, SENT, FAILED }

    private final AtomicReference<Phase> phase = new AtomicReference<>(Phase.READY);
    private final Replay.Options options;
    private ReplayFile prepared;

    private ReplayControl(Replay.Options options) {
        this.options = options;
        try {
            prepared = options.prepare();
        } catch (Exception failure) {
            failure.printStackTrace(System.err);
            phase.set(Phase.FAILED);
        }
    }

    static void serve(Replay.Options options) throws IOException {
        var control = new ReplayControl(options);
        var server = HttpServer.create(new InetSocketAddress(8080), 0);
        server.createContext("/status", exchange -> control.handle(exchange, "/status", "GET"));
        server.createContext("/start", exchange -> control.handle(exchange, "/start", "POST"));
        server.start();
    }

    private void handle(HttpExchange exchange, String path, String method) throws IOException {
        try (exchange) {
            if (!exchange.getRequestURI().getPath().equals(path)) {
                exchange.sendResponseHeaders(404, -1);
                return;
            }
            if (!exchange.getRequestMethod().equals(method)) {
                exchange.getResponseHeaders().set("Allow", method);
                exchange.sendResponseHeaders(405, -1);
                return;
            }
            if (method.equals("POST")) {
                if (phase.compareAndSet(Phase.READY, Phase.RUNNING) ||
                        phase.compareAndSet(Phase.FAILED, Phase.RUNNING)) {
                    long started = System.currentTimeMillis();
                    new Thread(() -> run(started), "replay-producer").start();
                }
            }
            byte[] body = Observation.JSON.writeValueAsBytes(Map.of("mode", options.mode(), "phase", phase.get()));
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
        }
    }

    private void run(long started) {
        try {
            if (prepared == null) prepared = options.prepare();
            Replay.run(options, prepared, started);
            phase.set(Phase.SENT);
            if (prepared != null) {
                try {
                    prepared.close();
                } catch (IOException failure) {
                    failure.printStackTrace(System.err);
                } finally {
                    prepared = null;
                }
            }
        } catch (Exception exception) {
            exception.printStackTrace(System.err);
            phase.set(Phase.FAILED);
        }
    }
}
