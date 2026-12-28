#include "LocalWsServer.h"

#include <juce_core/juce_core.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib, "ws2_32.lib")
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <sstream>
#include <thread>
#include <vector>

namespace {
constexpr size_t kMaxHttpHeaderBytes = 4096;
constexpr size_t kMaxWsPayloadBytes = 256 * 1024;
constexpr size_t kMaxAccumBytes = 512 * 1024;

// Minimal SHA-1 for RFC-6455 Sec-WebSocket-Accept handshake
inline uint32_t rol32(uint32_t v, unsigned bits) {
    return (v << bits) | (v >> (32 - bits));
}

std::string toLowerAscii(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return s;
}

std::string trimAscii(std::string s) {
    while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' || s.front() == '\n')) {
        s.erase(s.begin());
    }
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n')) {
        s.pop_back();
    }
    return s;
}

std::string getHeaderValueCI(const std::string& headers, const std::string& targetName) {
    std::string targetLower = toLowerAscii(targetName);
    size_t pos = 0;
    while (pos < headers.size()) {
        size_t lineEnd = headers.find("\r\n", pos);
        if (lineEnd == std::string::npos) lineEnd = headers.size();
        std::string line = headers.substr(pos, lineEnd - pos);
        size_t colon = line.find(':');
        if (colon != std::string::npos) {
            std::string key = toLowerAscii(trimAscii(line.substr(0, colon)));
            if (key == targetLower) {
                return trimAscii(line.substr(colon + 1));
            }
        }
        if (lineEnd >= headers.size()) break;
        pos = lineEnd + 2;
    }
    return {};
}

bool startsWithCI(const std::string& s, const std::string& prefix) {
    if (s.size() < prefix.size()) return false;
    return toLowerAscii(s.substr(0, prefix.size())) == toLowerAscii(prefix);
}

bool isLoopbackHostOrigin(const std::string& origin, const std::string& schemeHost) {
    if (!startsWithCI(origin, schemeHost)) return false;
    if (origin.size() == schemeHost.size()) return true;
    char next = origin[schemeHost.size()];
    return next == ':' || next == '/';
}

bool isAllowedOrigin(const std::string& origin) {
    // Empty origin covers non-browser local CLI tools connecting directly to 127.0.0.1
    if (origin.empty()) return true;
    if (isLoopbackHostOrigin(origin, "http://localhost") ||
        isLoopbackHostOrigin(origin, "https://localhost") ||
        isLoopbackHostOrigin(origin, "http://127.0.0.1") ||
        isLoopbackHostOrigin(origin, "https://127.0.0.1") ||
        isLoopbackHostOrigin(origin, "tauri://localhost") ||
        toLowerAscii(origin) == "app://-") {
        return true;
    }

    // Optional explicit comma-separated allowlist for remote dev preview hosts
    if (const char* envAllow = std::getenv("CADENCE_ALLOWED_ORIGINS")) {
        std::string allowStr(envAllow);
        size_t start = 0;
        std::string originLower = toLowerAscii(origin);
        while (start < allowStr.size()) {
            size_t comma = allowStr.find(',', start);
            std::string item = trimAscii(allowStr.substr(start, comma == std::string::npos ? std::string::npos : comma - start));
            if (!item.empty() && toLowerAscii(item) == originLower) {
                return true;
            }
            if (comma == std::string::npos) break;
            start = comma + 1;
        }
    }
    return false;
}

#ifdef _WIN32
bool sendAll(SOCKET sock, const uint8_t* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        int n = send(sock, reinterpret_cast<const char*>(data + sent), static_cast<int>(len - sent), 0);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

bool sendWsFrame(SOCKET sock, uint8_t opcode, const uint8_t* payload, size_t len) {
    std::vector<uint8_t> frame;
    frame.reserve(len + 10);
    frame.push_back(static_cast<uint8_t>(0x80 | (opcode & 0x0F))); // FIN + opcode
    if (len < 126) {
        frame.push_back(static_cast<uint8_t>(len));
    } else if (len < 65536) {
        frame.push_back(126);
        frame.push_back(static_cast<uint8_t>((len >> 8) & 0xFF));
        frame.push_back(static_cast<uint8_t>(len & 0xFF));
    } else {
        frame.push_back(127);
        for (int i = 7; i >= 0; --i) {
            frame.push_back(static_cast<uint8_t>((len >> (i * 8)) & 0xFF));
        }
    }
    if (len > 0 && payload != nullptr) {
        frame.insert(frame.end(), payload, payload + len);
    }
    return sendAll(sock, frame.data(), frame.size());
}
#endif

std::string sha1Base64(const std::string& input) {
    uint64_t bitLen = static_cast<uint64_t>(input.size()) * 8;
    std::vector<uint8_t> data(input.begin(), input.end());
    data.push_back(0x80);
    while ((data.size() % 64) != 56) data.push_back(0x00);
    for (int i = 7; i >= 0; --i) data.push_back(static_cast<uint8_t>((bitLen >> (i * 8)) & 0xFF));

    uint32_t h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    for (size_t offset = 0; offset < data.size(); offset += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; ++i) {
            w[i] = (static_cast<uint32_t>(data[offset + i * 4]) << 24)
                 | (static_cast<uint32_t>(data[offset + i * 4 + 1]) << 16)
                 | (static_cast<uint32_t>(data[offset + i * 4 + 2]) << 8)
                 |  static_cast<uint32_t>(data[offset + i * 4 + 3]);
        }
        for (int i = 16; i < 80; ++i) w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);

        uint32_t a = h0, b = h1, c = h2, d = h3, e = h4;
        for (int i = 0; i < 80; ++i) {
            uint32_t f, k;
            if (i < 20)      { f = (b & c) | ((~b) & d); k = 0x5A827999; }
            else if (i < 40) { f = b ^ c ^ d;            k = 0x6ED9EBA1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
            else             { f = b ^ c ^ d;            k = 0xCA62C1D6; }
            uint32_t temp = rol32(a, 5) + f + e + k + w[i];
            e = d; d = c; c = rol32(b, 30); b = a; a = temp;
        }
        h0 += a; h1 += b; h2 += c; h3 += d; h4 += e;
    }

    uint8_t digest[20];
    uint32_t hs[5] = { h0, h1, h2, h3, h4 };
    for (int i = 0; i < 5; ++i) {
        digest[i * 4 + 0] = static_cast<uint8_t>((hs[i] >> 24) & 0xFF);
        digest[i * 4 + 1] = static_cast<uint8_t>((hs[i] >> 16) & 0xFF);
        digest[i * 4 + 2] = static_cast<uint8_t>((hs[i] >> 8) & 0xFF);
        digest[i * 4 + 3] = static_cast<uint8_t>(hs[i] & 0xFF);
    }
    return juce::Base64::toBase64(digest, 20).toStdString();
}
} // namespace

struct LocalWsServer::Impl {
#ifdef _WIN32
    SOCKET listenSock = INVALID_SOCKET;
    SOCKET clientSock = INVALID_SOCKET;
#endif
    std::atomic<bool> stopRequested{ false };
    std::atomic<bool> clientConnected{ false };
    std::mutex sendMutex;
    std::thread acceptThread;
};

LocalWsServer::LocalWsServer(int port) : port_(port), impl_(new Impl()) {}

LocalWsServer::~LocalWsServer() {
    stop();
    delete impl_;
}

bool LocalWsServer::hasClient() const {
    return impl_->clientConnected.load();
}

bool LocalWsServer::start(MessageHandler onMessage) {
    onMessage_ = std::move(onMessage);
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;

    impl_->listenSock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (impl_->listenSock == INVALID_SOCKET) return false;

    int opt = 1;
    setsockopt(impl_->listenSock, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<u_short>(port_));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr); // STRICTLY localhost

    if (bind(impl_->listenSock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
        closesocket(impl_->listenSock);
        impl_->listenSock = INVALID_SOCKET;
        return false;
    }
    if (listen(impl_->listenSock, 1) == SOCKET_ERROR) {
        closesocket(impl_->listenSock);
        impl_->listenSock = INVALID_SOCKET;
        return false;
    }

    running_ = true;
    impl_->stopRequested.store(false);

    impl_->acceptThread = std::thread([this]() {
        while (!impl_->stopRequested.load()) {
            SOCKET client = accept(impl_->listenSock, nullptr, nullptr);
            if (client == INVALID_SOCKET) break;

            // Disable Nagle algorithm for lowest IPC control latency
            int nodelay = 1;
            setsockopt(client, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));

            // 60 s idle read timeout to prevent stalled clients from blocking the single IPC slot forever
            DWORD recvTimeoutMs = 60000;
            setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&recvTimeoutMs), sizeof(recvTimeoutMs));

            // Read HTTP Upgrade request (strictly capped at kMaxHttpHeaderBytes)
            std::string req;
            req.reserve(1024);
            char reqChunk[1024];
            while (req.find("\r\n\r\n") == std::string::npos && req.size() < kMaxHttpHeaderBytes) {
                int n = recv(client, reqChunk, static_cast<int>(sizeof(reqChunk)), 0);
                if (n <= 0) break;
                req.append(reqChunk, static_cast<size_t>(n));
            }
            if (req.find("\r\n\r\n") == std::string::npos) {
                closesocket(client);
                continue;
            }

            // Enforce strict Origin allowlist so untrusted browser tabs cannot hijack localhost IPC
            std::string origin = getHeaderValueCI(req, "Origin");
            if (!isAllowedOrigin(origin)) {
                const char* forbidden = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                sendAll(client, reinterpret_cast<const uint8_t*>(forbidden), std::strlen(forbidden));
                closesocket(client);
                continue;
            }

            std::string wsKey = getHeaderValueCI(req, "Sec-WebSocket-Key");
            if (wsKey.empty()) {
                closesocket(client);
                continue;
            }

            std::string acceptVal = sha1Base64(wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
            std::ostringstream resp;
            resp << "HTTP/1.1 101 Switching Protocols\r\n"
                 << "Upgrade: websocket\r\n"
                 << "Connection: Upgrade\r\n"
                 << "Sec-WebSocket-Accept: " << acceptVal << "\r\n\r\n";
            std::string respStr = resp.str();
            if (!sendAll(client, reinterpret_cast<const uint8_t*>(respStr.data()), respStr.size())) {
                closesocket(client);
                continue;
            }

            {
                std::lock_guard<std::mutex> lock(impl_->sendMutex);
                if (impl_->clientSock != INVALID_SOCKET) {
                    sendWsFrame(impl_->clientSock, 0x8, nullptr, 0);
                    closesocket(impl_->clientSock);
                }
                impl_->clientSock = client;
                impl_->clientConnected.store(true);
            }

            // Frame read loop: supports masked text, fragmented text (FIN=0 + 0x0), Ping/Pong, and Close
            std::vector<uint8_t> accum;
            std::string fragBuffer;
            bool inFragmentedText = false;
            uint8_t chunk[4096];

            while (!impl_->stopRequested.load()) {
                int r = recv(client, reinterpret_cast<char*>(chunk), sizeof(chunk), 0);
                if (r <= 0) break;
                if (accum.size() + static_cast<size_t>(r) > kMaxAccumBytes) {
                    break; // Guard against unbounded buffer growth
                }
                accum.insert(accum.end(), chunk, chunk + r);

                while (accum.size() >= 2) {
                    uint8_t b0 = accum[0];
                    uint8_t b1 = accum[1];
                    bool fin = (b0 & 0x80) != 0;
                    uint8_t opcode = b0 & 0x0F;
                    bool masked = (b1 & 0x80) != 0;
                    uint64_t payloadLen = b1 & 0x7F;
                    size_t headerLen = 2;

                    if (payloadLen == 126) {
                        if (accum.size() < 4) break;
                        payloadLen = (static_cast<uint64_t>(accum[2]) << 8) | accum[3];
                        headerLen = 4;
                    } else if (payloadLen == 127) {
                        if (accum.size() < 10) break;
                        payloadLen = 0;
                        for (int i = 0; i < 8; ++i) payloadLen = (payloadLen << 8) | accum[2 + i];
                        headerLen = 10;
                    }

                    if (payloadLen > kMaxWsPayloadBytes) {
                        accum.clear();
                        goto disconnect_client;
                    }

                    size_t maskLen = masked ? 4 : 0;
                    if (accum.size() < headerLen + maskLen + static_cast<size_t>(payloadLen)) break;

                    std::string payloadText;
                    payloadText.resize(static_cast<size_t>(payloadLen));
                    const uint8_t* maskKey = masked ? &accum[headerLen] : nullptr;
                    const uint8_t* payload = &accum[headerLen + maskLen];
                    for (uint64_t i = 0; i < payloadLen; ++i) {
                        payloadText[static_cast<size_t>(i)] = static_cast<char>(
                            masked ? (payload[i] ^ maskKey[i & 3]) : payload[i]
                        );
                    }
                    accum.erase(accum.begin(), accum.begin() + static_cast<ptrdiff_t>(headerLen + maskLen + static_cast<size_t>(payloadLen)));

                    if (opcode == 0x8) { // Close
                        std::lock_guard<std::mutex> lock(impl_->sendMutex);
                        if (impl_->clientSock == client) {
                            sendWsFrame(client, 0x8, nullptr, 0);
                        }
                        goto disconnect_client;
                    }
                    if (opcode == 0x9) { // Ping -> reply Pong echoing payload
                        std::lock_guard<std::mutex> lock(impl_->sendMutex);
                        if (impl_->clientSock == client) {
                            if (!sendWsFrame(client, 0xA, reinterpret_cast<const uint8_t*>(payloadText.data()), payloadText.size())) {
                                goto disconnect_client;
                            }
                        }
                        continue;
                    }
                    if (opcode == 0xA) { // Pong
                        continue;
                    }

                    if (opcode == 0x1) { // Text
                        if (fin) {
                            inFragmentedText = false;
                            fragBuffer.clear();
                            if (onMessage_) onMessage_(payloadText);
                        } else {
                            inFragmentedText = true;
                            fragBuffer = std::move(payloadText);
                        }
                    } else if (opcode == 0x0 && inFragmentedText) { // Continuation
                        if (fragBuffer.size() + payloadText.size() > kMaxWsPayloadBytes) {
                            goto disconnect_client;
                        }
                        fragBuffer += payloadText;
                        if (fin) {
                            inFragmentedText = false;
                            std::string complete = std::move(fragBuffer);
                            fragBuffer.clear();
                            if (onMessage_) onMessage_(complete);
                        }
                    }
                }
            }

        disconnect_client:
            std::lock_guard<std::mutex> lock(impl_->sendMutex);
            if (impl_->clientSock == client) {
                closesocket(impl_->clientSock);
                impl_->clientSock = INVALID_SOCKET;
                impl_->clientConnected.store(false);
            }
        }
    });
    return true;
#else
    DBG("LocalWsServer Windows Winsock2 build target; run on Windows 10/11.");
    juce::ignoreUnused(onMessage);
    return false;
#endif
}

void LocalWsServer::sendText(const std::string& text) {
#ifdef _WIN32
    std::lock_guard<std::mutex> lock(impl_->sendMutex);
    if (impl_->clientSock == INVALID_SOCKET) return;
    if (!sendWsFrame(impl_->clientSock, 0x1, reinterpret_cast<const uint8_t*>(text.data()), text.size())) {
        closesocket(impl_->clientSock);
        impl_->clientSock = INVALID_SOCKET;
        impl_->clientConnected.store(false);
    }
#else
    juce::ignoreUnused(text);
#endif
}

void LocalWsServer::stop() {
#ifdef _WIN32
    impl_->stopRequested.store(true);
    {
        std::lock_guard<std::mutex> lock(impl_->sendMutex);
        if (impl_->clientSock != INVALID_SOCKET) {
            closesocket(impl_->clientSock);
            impl_->clientSock = INVALID_SOCKET;
            impl_->clientConnected.store(false);
        }
    }
    if (impl_->listenSock != INVALID_SOCKET) {
        closesocket(impl_->listenSock);
        impl_->listenSock = INVALID_SOCKET;
    }
    if (impl_->acceptThread.joinable()) impl_->acceptThread.join();
    if (running_) {
        WSACleanup();
        running_ = false;
    }
#endif
}
