#include "AudioEngine.h"
#include "LocalWsServer.h"

#include <atomic>
#include <chrono>
#include <csignal>
#include <iostream>
#include <memory>
#include <thread>

namespace {
std::atomic<bool> gQuit{ false };
void handleSignal(int) { gQuit.store(true); }
}

int main() {
    std::signal(SIGINT, handleSignal);
    std::signal(SIGTERM, handleSignal);

    std::cout << "Starting CadenceEngine..." << std::endl;

    juce::ScopedJuceInitialiser_GUI juceInit;

    auto engine = std::make_unique<NativeAudioEngine>();
    engine->initialise("Windows Audio (Exclusive Mode)");

    LocalWsServer server(9420);
    const bool started = server.start([&](const std::string& msg) {
        std::string reply;
        engine->handleJsonCommand(msg, reply);
        if (!reply.empty()) {
            server.sendText(reply);
        }
    });

    if (!started) {
        std::cerr << "Failed to bind localhost WebSocket IPC on ws://127.0.0.1:9420" << std::endl;
        return 1;
    }

    std::cout << "CadenceEngine listening on ws://127.0.0.1:9420" << std::endl;
    std::cout << "Press Ctrl+C to stop." << std::endl;

    while (!gQuit.load()) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50)); // 20 Hz live telemetry
        if (server.hasClient()) {
            server.sendText(engine->buildTelemetryJson());
        }
    }

    server.stop();
    engine->shutdown();
    return 0;
}
