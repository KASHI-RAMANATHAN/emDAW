#pragma once

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>
#include <juce_dsp/juce_dsp.h>

#include <array>
#include <atomic>
#include <string>

struct NativeVocalParams {
    std::atomic<bool> fxEnabled{ true };
    std::atomic<bool> pitchEnabled{ true };
    std::atomic<float> retuneSpeedMs{ 16.0f };
    std::atomic<float> humanize{ 28.0f };
    std::atomic<float> pitchMix{ 100.0f };
    std::atomic<float> formantPreserve{ 92.0f };
    std::atomic<float> metallicCharacter{ 18.0f };

    std::atomic<bool> gateEnabled{ false };
    std::atomic<float> gateThresholdDb{ -42.0f };
    std::atomic<float> gateReductionDb{ -30.0f };

    std::atomic<bool> satEnabled{ true };
    std::atomic<float> satDrive{ 22.0f };
    std::atomic<float> satWarmth{ 72.0f };
    std::atomic<float> satMix{ 28.0f };

    std::atomic<bool> deEsserEnabled{ false };
    std::atomic<float> deEsserThresholdDb{ -22.0f };
    std::atomic<float> deEsserAmount{ 45.0f };
    std::atomic<float> deEsserFreqHz{ 6500.0f };

    std::atomic<bool> eqEnabled{ true };
    std::atomic<float> highPassHz{ 85.0f };
    std::atomic<float> lowGainDb{ -0.5f };
    std::atomic<float> midGainDb{ -2.5f };
    std::atomic<float> presenceGainDb{ 2.2f };
    std::atomic<float> airGainDb{ 2.0f };

    std::atomic<bool> compEnabled{ true };
    std::atomic<float> compThresholdDb{ -18.0f };
    std::atomic<float> compRatio{ 3.6f };
    std::atomic<float> compAttackMs{ 12.0f };
    std::atomic<float> compReleaseMs{ 140.0f };
    std::atomic<float> compMakeupDb{ 3.0f };

    std::atomic<bool> reverbEnabled{ true };
    std::atomic<float> reverbDecaySec{ 1.55f };
    std::atomic<float> reverbPreDelayMs{ 28.0f };
    std::atomic<float> reverbDamping{ 62.0f };
    std::atomic<float> reverbMix{ 18.0f };

    std::atomic<bool> delayEnabled{ true };
    std::atomic<float> delayTimeSec{ 0.25f };
    std::atomic<float> delayFeedback{ 24.0f };
    std::atomic<float> delayTone{ 46.0f };
    std::atomic<bool> delayPingPong{ true };
    std::atomic<float> delayMix{ 12.0f };
    std::atomic<float> bpm{ 120.0f };

    std::array<std::atomic<int>, 12> scaleMask{};

    NativeVocalParams() {
        // Default C natural minor
        constexpr int cMinor[12] = { 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0 };
        for (int i = 0; i < 12; ++i) scaleMask[static_cast<size_t>(i)].store(cMinor[i]);
    }
};

struct NativeTelemetrySnapshot {
    std::string deviceType;
    std::string inputDevice;
    std::string outputDevice;
    double sampleRate = 48000.0;
    int bufferSize = 128;
    int inputLatencySamples = 0;
    int outputLatencySamples = 0;
    double cpuLoadPercent = 0.0;
    int xruns = 0;
    float inputPeak = 0.0f;
    float masterPeak = 0.0f;
    float detectedHz = 0.0f;
    float targetHz = 0.0f;
    float centsOff = 0.0f;
    bool voiced = false;
    bool recording = false;
};

/**
 * Real-time lock-free JUCE AudioIODeviceCallback engine.
 * Supports WASAPI Exclusive (ultra-low latency) and Steinberg ASIO (when SDK provided).
 * Zero allocations on the audio thread.
 */
class NativeAudioEngine : public juce::AudioIODeviceCallback {
public:
    enum class MonitorMode { Off = 0, Dry = 1, Wet = 2 };

    NativeAudioEngine();
    ~NativeAudioEngine() override;

    bool initialise(const juce::String& preferredDeviceType = "Windows Audio (Exclusive Mode)");
    void shutdown();

    void handleJsonCommand(const std::string& jsonText, std::string& replyJson);
    std::string buildDevicesJson() const;
    std::string buildTelemetryJson() const;

    // juce::AudioIODeviceCallback
    void audioDeviceAboutToStart(juce::AudioIODevice* device) override;
    void audioDeviceStopped() override;
    void audioDeviceIOCallbackWithContext(
        const float* const* inputChannelData,
        int numInputChannels,
        float* const* outputChannelData,
        int numOutputChannels,
        int numSamples,
        const juce::AudioIODeviceCallbackContext& context) override;

private:
    float detectPitchHz(float& outConfidence);
    float snapMidiToScale(float midi, float hysteresisSemitones);
    void updateTargetGrain(float hz);
    void updateEqCoefficients();
    bool startWavRecording(const juce::String& filePath);
    void stopWavRecording();

    juce::AudioDeviceManager deviceManager_;
    juce::TimeSliceThread writerThread_{ "CadenceWavWriter" };
    std::unique_ptr<juce::AudioFormatWriter::ThreadedWriter> threadedWriter_;
    juce::CriticalSection writerLock_;

    std::atomic<int> monitorMode_{ static_cast<int>(MonitorMode::Wet) };
    std::atomic<float> monitorGain_{ 0.92f };
    std::atomic<float> masterGain_{ 0.92f };
    std::atomic<bool> recording_{ false };
    std::atomic<bool> playing_{ false };
    std::atomic<int> xrunCount_{ 0 };

    NativeVocalParams params_;

    // Pre-allocated lock-free DSP state (zero malloc on audio thread)
    double sampleRate_ = 48000.0;
    int bufferSize_ = 128;

    static constexpr int kHannSize = 1024;
    std::array<float, kHannSize> hannLut_{};

    static constexpr int kDsBufSize = 1024;
    std::array<float, kDsBufSize> dsBuf_{};
    std::array<float, kDsBufSize> yinLin_{};
    std::array<float, 512> yinBuf_{};
    int dsIdx_ = 0;
    int decimToggle_ = 0;
    float decimAcc_ = 0.0f;
    float lpDcPrevX_ = 0.0f;
    float lpDcPrevY_ = 0.0f;
    float lpState1_ = 0.0f;
    float lpState2_ = 0.0f;
    float lpAlpha_ = 0.12f;
    float fullEnergyAcc_ = 0.0f;
    float lowEnergyAcc_ = 0.0f;
    int energyCount_ = 0;
    int hopCounter_ = 0;

    float hist0_ = 0.0f, hist1_ = 0.0f, hist2_ = 0.0f;
    int histCount_ = 0;
    float pendingJumpHz_ = 0.0f;
    int pendingJumpCount_ = 0;
    float lockedMidi_ = 0.0f;
    bool hasLockedMidi_ = false;
    int noteHoldFrames_ = 0;
    int unvoicedCount_ = 0;

    static constexpr int kDelaySize = 4096;
    std::array<float, kDelaySize> pitchDelayBuf_{};
    int pitchWriteIdx_ = 0;
    float pitchPhase_ = 0.0f;
    float currentRatio_ = 1.0f;
    float targetRatio_ = 1.0f;
    float grainSamples_ = 1152.0f;
    float targetGrain_ = 1152.0f;
    float grainSlew_ = 0.0012f;
    float voicedGate_ = 0.0f;
    float gateAttack_ = 0.004f;
    float gateRelease_ = 0.0013f;

    static constexpr int kCombSize = 2048;
    std::array<float, kCombSize> combBuf_{};
    int combWriteIdx_ = 0;
    float combLp_ = 0.0f;
    float combHpPrev_ = 0.0f;
    float combDelaySmooth_ = 300.0f;
    float combDelaySlew_ = 0.0017f;

    float fLowLp_ = 0.0f;
    float fMidLp_ = 0.0f;
    float fLowCoeff_ = 0.93f;
    float fMidCoeff_ = 0.76f;
    float satLp_ = 0.0f;
    float satDcPrevX_ = 0.0f;
    float satDcPrevY_ = 0.0f;
    float satDcCoeff_ = 0.9979f;
    float gateEnv_ = 0.0f;
    float gateGain_ = 1.0f;
    int gateHoldCtr_ = 0;
    float deBpX1_ = 0.0f, deBpX2_ = 0.0f, deBpY1_ = 0.0f, deBpY2_ = 0.0f;
    float deEnv_ = 0.0f;
    float deGain_ = 1.0f;
    float compEnv_ = 0.0f;

    // Power-of-2 delay buffer supports up to ~2.7s @ 96kHz / ~5.4s @ 48kHz with zero heap allocs
    static constexpr int kFxDelaySize = 262144;
    static constexpr int kFxDelayMask = kFxDelaySize - 1;
    std::array<float, kFxDelaySize> delayL_{};
    std::array<float, kFxDelaySize> delayR_{};
    float delayLpL_ = 0.0f;
    float delayLpR_ = 0.0f;
    int delayWriteIdx_ = 0;

    juce::dsp::IIR::Filter<float> hpf_, eqLow_, eqMid_, eqPres_, eqAir_;
    std::atomic<bool> eqDirty_{ true };

    // Tracking & telemetry atomics
    float lastValidHz_ = 0.0f;
    float lastTargetHz_ = 0.0f;
    float lastConfidence_ = 0.0f;
    int voicedHold_ = 0;
    std::atomic<float> inputPeak_{ 0.0f };
    std::atomic<float> masterPeak_{ 0.0f };
    std::atomic<float> detectedHz_{ 0.0f };
    std::atomic<float> targetHz_{ 0.0f };
    std::atomic<float> centsOff_{ 0.0f };
    std::atomic<bool> voiced_{ false };
    std::atomic<double> callbackCpuMs_{ 0.0 };
    std::string lastRecordingPath_;
};
