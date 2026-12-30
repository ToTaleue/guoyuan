package org.guoyuan.stream;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.concurrent.atomic.AtomicReference;

/** Controls replay rounds. Kafka retains the reset boundary across service restarts. */
final class ReplayControl {
    private enum Phase { READY, RUNNING, SENT, RESETTING, FAILED }

    private final AtomicReference<Phase> phase = new AtomicReference<>(Phase.READY);
    private final Replay.Options options;
    private ReplayFile prepared;
    private volatile long round;
    private Thread producer;
    private final boolean roundsEnabled = Boolean.parseBoolean(System.getenv("REPLAY_ROUNDS_ENABLED"));

    private ReplayControl(Replay.Options options) {
        this.options = options;
        try {
            round = Replay.currentRound();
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
        server.createContext("/reset", exchange -> control.handle(exchange, "/reset", "POST"));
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
            if (path.equals("/reset") && !roundsEnabled) {
                exchange.sendResponseHeaders(404, -1);
                return;
            }
            if (path.equals("/start")) start();
            if (path.equals("/reset")) reset();
            var status = new java.util.LinkedHashMap<String, Object>();
            status.put("mode", options.mode());
            status.put("phase", phase.get());
            if (roundsEnabled) status.put("round", round);
            byte[] body = Observation.JSON.writeValueAsBytes(status);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
        }
    }

    private synchronized void start() {
        if (phase.get() != Phase.READY && phase.get() != Phase.FAILED) return;
        phase.set(Phase.RUNNING);
        producer = new Thread(() -> run(System.currentTimeMillis()), "replay-producer");
        producer.start();
    }

    private synchronized void reset() {
        if (phase.get() == Phase.RESETTING) return;
        phase.set(Phase.RESETTING);
        var previous = producer;
        new Thread(() -> {
            try {
                if (previous != null && previous.isAlive()) {
                    previous.interrupt();
                    previous.join();
                }
                long next = Math.addExact(Replay.currentRound(), 1);
                Replay.reset(next);
                round = next;
                phase.set(Phase.READY);
            } catch (Exception failure) {
                failure.printStackTrace(System.err);
                phase.set(Phase.FAILED);
            }
        }, "replay-reset").start();
    }

    private void run(long started) {
        try {
            if (prepared == null) prepared = options.prepare();
            round = Replay.currentRound();
            Replay.run(options, prepared, started, round);
            phase.compareAndSet(Phase.RUNNING, Phase.SENT);
        } catch (Exception exception) {
            if (phase.compareAndSet(Phase.RUNNING, Phase.FAILED)) exception.printStackTrace(System.err);
        }
    }
}
