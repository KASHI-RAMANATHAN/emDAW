#pragma once

#include <functional>
#include <string>

/**
 * Minimal localhost-only RFC-6455 WebSocket server (127.0.0.1:9420)
 * using native Winsock2 on Windows (zero external Boost/OpenSSL dependencies).
 * Designed specifically for low-overhead JSON IPC between the Cadence Studio UI
 * and the native JUCE WASAPI Exclusive / ASIO engine.
 */
class LocalWsServer {
public:
    using MessageHandler = std::function<void(const std::string& jsonText)>;

    explicit LocalWsServer(int port = 9420);
    ~LocalWsServer();

    bool start(MessageHandler onMessage);
    void stop();
    void sendText(const std::string& text);
    bool hasClient() const;
    int getPort() const { return port_; }

private:
    int port_;
    bool running_ = false;
    MessageHandler onMessage_;

    struct Impl;
    Impl* impl_ = nullptr;
};
