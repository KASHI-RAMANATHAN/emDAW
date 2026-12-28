#include "AudioEngine.h"

#include <algorithm>
#include <chrono>
#include <cmath>

namespace {
inline float fastTanh(float x) {
    if (x > 3.0f) return 1.0f;
    if (x < -3.0f) return -1.0f;
    float x2 = x * x;
    return (x * (27.0f + x2)) / (27.0f + 9.0f * x2);
}

inline float freqToMidi(float f) {
    return f > 0.0f ? 69.0f + 12.0f * std::log2(f / 440.0f) : 0.0f;
}

inline float midiToFreq(float m) {
    return 440.0f * std::pow(2.0f, (m - 69.0f) / 12.0f);
}

inline float median3(float a, float b, float c) {
    if (a > b) {
        if (b > c) return b;
        return a > c ? c : a;
    }
    if (a > c) return a;
    return b > c ? c : b;
}
} // namespace

NativeAudioEngine::NativeAudioEngine() {
    delayL_.assign(kFxDelaySize, 0.0f);
    delayR_.assign(kFxDelaySize, 0.0f);
    for (int i = 0; i < kHannSize; ++i) {
        hannLut_[static_cast<size_t>(i)] =
            0.5f * (1.0f - std::cos((juce::MathConstants<float>::twoPi * static_cast<float>(i)) / kHannSize));
    }
    writerThread_.startThread(juce::Thread::Priority::background);
}

NativeAudioEngine::~NativeAudioEngine() {
    shutdown();
    writerThread_.stopThread(2000);
}

bool NativeAudioEngine::initialise(const juce::String& preferredDeviceType) {
    auto res = deviceManager_.initialise(1, 2, nullptr, true);
    if (res.isNotEmpty()) {
        DBG("DeviceManager init error: " + res);
    }

    // Prefer ASIO if built & present, otherwise WASAPI Exclusive for lowest Windows latency
    const auto& types = deviceManager_.getAvailableDeviceTypes();
    for (auto* t : types) {
        if (t->getTypeName() == preferredDeviceType ||
            (preferredDeviceType.containsIgnoreCase("ASIO") && t->getTypeName().containsIgnoreCase("ASIO")) ||
            (t->getTypeName().containsIgnoreCase("Exclusive"))) {
            deviceManager_.setCurrentAudioDeviceType(t->getTypeName(), true);
            break;
        }
    }

    // Request lowest practical buffer (128 samples ~2.67ms @ 48kHz)
    juce::AudioDeviceManager::AudioDeviceSetup setup;
    deviceManager_.getAudioDeviceSetup(setup);
    setup.bufferSize = 128;
    setup.sampleRate = 48000.0;
    deviceManager_.setAudioDeviceSetup(setup, true);
    deviceManager_.addAudioCallback(this);
    return true;
}

void NativeAudioEngine::shutdown() {
    stopWavRecording();
    deviceManager_.removeAudioCallback(this);
    deviceManager_.closeAudioDevice();
}

void NativeAudioEngine::audioDeviceAboutToStart(juce::AudioIODevice* device) {
    if (!device) return;
    sampleRate_ = device->getCurrentSampleRate();
    bufferSize_ = device->getCurrentBufferSizeSamples();
    const float sr = static_cast<float>(sampleRate_);
    grainSamples_ = 0.024f * sr;
    targetGrain_ = grainSamples_;
    grainSlew_ = 1.0f - std::exp(-1.0f / (0.018f * sr));
    gateAttack_ = 1.0f - std::exp(-1.0f / (0.005f * sr));
    gateRelease_ = 1.0f - std::exp(-1.0f / (0.016f * sr));
    lpAlpha_ = 1.0f - std::exp((-juce::MathConstants<float>::twoPi * 950.0f) / sr);
    combDelaySmooth_ = sr / 160.0f;
    combDelaySlew_ = 1.0f - std::exp(-1.0f / (0.012f * sr));
    fLowCoeff_ = std::exp((-juce::MathConstants<float>::twoPi * 520.0f) / sr);
    fMidCoeff_ = std::exp((-juce::MathConstants<float>::twoPi * 2100.0f) / sr);
    satDcCoeff_ = std::clamp(std::exp((-juce::MathConstants<float>::twoPi * 16.0f) / sr), 0.985f, 0.9985f);

    dsBuf_.fill(0.0f);
    yinLin_.fill(0.0f);
    yinBuf_.fill(1.0f);
    pitchDelayBuf_.fill(0.0f);
    combBuf_.fill(0.0f);
    std::fill(delayL_.begin(), delayL_.end(), 0.0f);
    std::fill(delayR_.begin(), delayR_.end(), 0.0f);
    delayLpL_ = 0.0f;
    delayLpR_ = 0.0f;
    delayWriteIdx_ = 0;
    dsIdx_ = 0; decimToggle_ = 0; decimAcc_ = 0.0f;
    lpDcPrevX_ = 0.0f; lpDcPrevY_ = 0.0f; lpState1_ = 0.0f; lpState2_ = 0.0f;
    fullEnergyAcc_ = 0.0f; lowEnergyAcc_ = 0.0f; energyCount_ = 0; hopCounter_ = 0;
    hist0_ = hist1_ = hist2_ = 0.0f; histCount_ = 0;
    pendingJumpHz_ = 0.0f; pendingJumpCount_ = 0;
    hasLockedMidi_ = false; noteHoldFrames_ = 0; unvoicedCount_ = 0;
    voicedGate_ = 0.0f; fLowLp_ = 0.0f; fMidLp_ = 0.0f;
    combLp_ = 0.0f; combHpPrev_ = 0.0f;
    satLp_ = 0.0f; satDcPrevX_ = 0.0f; satDcPrevY_ = 0.0f; compEnv_ = 0.0f;
    lastValidHz_ = 0.0f; lastTargetHz_ = 0.0f; voicedHold_ = 0;
    hpf_.reset(); eqLow_.reset(); eqMid_.reset(); eqPres_.reset(); eqAir_.reset();
    eqDirty_.store(true);
    updateEqCoefficients();
}

void NativeAudioEngine::audioDeviceStopped() {
    stopWavRecording();
}

void NativeAudioEngine::updateEqCoefficients() {
    if (!eqDirty_.exchange(false)) return;
    const float sr = static_cast<float>(sampleRate_);
    const bool en = params_.eqEnabled.load();
    hpf_.coefficients = juce::dsp::IIR::Coefficients<float>::makeHighPass(sr, en ? std::max(20.0f, params_.highPassHz.load()) : 20.0f, 0.707f);
    eqLow_.coefficients = juce::dsp::IIR::Coefficients<float>::makeLowShelf(sr, 160.0f, 0.707f, juce::Decibels::decibelsToGain(en ? params_.lowGainDb.load() : 0.0f));
    eqMid_.coefficients = juce::dsp::IIR::Coefficients<float>::makePeakFilter(sr, 340.0f, 1.2f, juce::Decibels::decibelsToGain(en ? params_.midGainDb.load() : 0.0f));
    eqPres_.coefficients = juce::dsp::IIR::Coefficients<float>::makePeakFilter(sr, 3200.0f, 0.95f, juce::Decibels::decibelsToGain(en ? params_.presenceGainDb.load() : 0.0f));
    eqAir_.coefficients = juce::dsp::IIR::Coefficients<float>::makeHighShelf(sr, 10000.0f, 0.707f, juce::Decibels::decibelsToGain(en ? params_.airGainDb.load() : 0.0f));
}

void NativeAudioEngine::updateTargetGrain(float hz) {
    if (hz < 65.0f) return;
    const float sr = static_cast<float>(sampleRate_);
    const float period = sr / hz;
    const float mult = hz < 115.0f ? 2.0f : (hz > 275.0f ? 6.0f : 4.0f);
    targetGrain_ = std::clamp(mult * period, 0.017f * sr, 0.032f * sr);
}

float NativeAudioEngine::snapMidiToScale(float midi, float hysteresisSemitones) {
    int best = static_cast<int>(std::round(midi));
    float bestDist = 999.0f;
    int base = static_cast<int>(std::floor(midi)) - 4;
    for (int m = base; m <= base + 8; ++m) {
        int pc = ((m % 12) + 12) % 12;
        if (params_.scaleMask[static_cast<size_t>(pc)].load() != 0) {
            float d = std::abs(static_cast<float>(m) - midi);
            if (d < bestDist) {
                bestDist = d;
                best = m;
            }
        }
    }

    if (hasLockedMidi_) {
        int lpc = ((static_cast<int>(std::round(lockedMidi_)) % 12) + 12) % 12;
        if (params_.scaleMask[static_cast<size_t>(lpc)].load() != 0) {
            float lockedDist = std::abs(lockedMidi_ - midi);
            if (static_cast<float>(best) != lockedMidi_ && lockedDist <= bestDist + hysteresisSemitones) {
                ++noteHoldFrames_;
                return lockedMidi_;
            }
        }
    }

    if (!hasLockedMidi_ || static_cast<float>(best) != lockedMidi_) {
        lockedMidi_ = static_cast<float>(best);
        hasLockedMidi_ = true;
        noteHoldFrames_ = 0;
    } else {
        ++noteHoldFrames_;
    }
    return static_cast<float>(best);
}

float NativeAudioEngine::detectPitchHz(float& outConfidence) {
    const float invCnt = 1.0f / static_cast<float>(std::max(1, energyCount_));
    const float fullRms = std::sqrt(fullEnergyAcc_ * invCnt);
    const float lowRms = std::sqrt(lowEnergyAcc_ * invCnt);
    fullEnergyAcc_ = 0.0f;
    lowEnergyAcc_ = 0.0f;
    energyCount_ = 0;

    if (fullRms < 0.009f || lowRms < 0.006f || lowRms < fullRms * 0.28f) {
        outConfidence = 0.0f;
        return 0.0f;
    }

    const float decimRate = static_cast<float>(sampleRate_) * 0.5f;
    const int yinWin = std::min(360, static_cast<int>(0.015f * decimRate));
    const int minLag = std::max(12, static_cast<int>(decimRate / 680.0f));
    const int maxLag = std::min({ static_cast<int>(yinBuf_.size()) - 4, kDsBufSize - yinWin - 4, static_cast<int>(decimRate / 65.0f) });
    const int need = yinWin + maxLag + 2;
    const int start = (dsIdx_ - need) & (kDsBufSize - 1);

    for (int i = 0; i < need; ++i) {
        yinLin_[static_cast<size_t>(i)] = dsBuf_[static_cast<size_t>((start + i) & (kDsBufSize - 1))];
    }

    yinBuf_[0] = 1.0f;
    float runningSum = 0.0f;
    float minVal = 1.0f;
    int minTau = -1;
    for (int tau = 1; tau <= maxLag; ++tau) {
        float sum = 0.0f;
        for (int j = 0; j < yinWin; j += 2) {
            float diff = yinLin_[static_cast<size_t>(j)] - yinLin_[static_cast<size_t>(j + tau)];
            sum += diff * diff;
        }
        runningSum += sum;
        float cmnd = runningSum > 1e-12f ? (sum * static_cast<float>(tau)) / runningSum : 1.0f;
        yinBuf_[static_cast<size_t>(tau)] = cmnd;
        if (tau >= minLag && cmnd < minVal) {
            minVal = cmnd;
            minTau = tau;
        }
    }

    int chosenTau = -1;
    float chosenVal = 1.0f;
    for (int tau = minLag; tau <= maxLag; ++tau) {
        if (yinBuf_[static_cast<size_t>(tau)] < 0.16f) {
            while (tau + 1 <= maxLag && yinBuf_[static_cast<size_t>(tau + 1)] < yinBuf_[static_cast<size_t>(tau)]) {
                ++tau;
            }
            chosenTau = tau;
            chosenVal = yinBuf_[static_cast<size_t>(tau)];
            break;
        }
    }
    if (chosenTau < 0 && minTau >= minLag && minVal < 0.28f) {
        chosenTau = minTau;
        chosenVal = minVal;
    }
    if (chosenTau < minLag) {
        outConfidence = std::max(0.0f, 1.0f - minVal);
        return 0.0f;
    }

    const int halfTau = static_cast<int>(std::round(static_cast<float>(chosenTau) * 0.5f));
    if (halfTau >= minLag + 1 && halfTau <= maxLag - 1) {
        int bestSub = halfTau;
        float bestSubVal = yinBuf_[static_cast<size_t>(halfTau)];
        for (int k = halfTau - 2; k <= halfTau + 2; ++k) {
            if (k >= minLag && k <= maxLag && yinBuf_[static_cast<size_t>(k)] < bestSubVal) {
                bestSubVal = yinBuf_[static_cast<size_t>(k)];
                bestSub = k;
            }
        }
        if (bestSubVal < chosenVal * 1.18f && bestSubVal < 0.18f) {
            chosenTau = bestSub;
            chosenVal = bestSubVal;
        }
    }

    float refinedTau = static_cast<float>(chosenTau);
    if (chosenTau > minLag && chosenTau < maxLag) {
        float y0 = yinBuf_[static_cast<size_t>(chosenTau - 1)];
        float y1 = yinBuf_[static_cast<size_t>(chosenTau)];
        float y2 = yinBuf_[static_cast<size_t>(chosenTau + 1)];
        float denom = 2.0f * (2.0f * y1 - y2 - y0);
        if (std::abs(denom) > 1e-12f) {
            refinedTau += std::clamp((y2 - y0) / denom, -0.5f, 0.5f);
        }
    }

    const float hz = decimRate / refinedTau;
    outConfidence = std::clamp(1.0f - chosenVal, 0.0f, 1.0f);
    if (hz < 65.0f || hz > 680.0f || outConfidence < 0.68f) return 0.0f;
    return hz;
}

void NativeAudioEngine::audioDeviceIOCallbackWithContext(
    const float* const* inputChannelData,
    int numInputChannels,
    float* const* outputChannelData,
    int numOutputChannels,
    int numSamples,
    const juce::AudioIODeviceCallbackContext&) {
    auto t0 = std::chrono::high_resolution_clock::now();

    for (int ch = 0; ch < numOutputChannels; ++ch) {
        juce::FloatVectorOperations::clear(outputChannelData[ch], numSamples);
    }

    const float* inL = (numInputChannels > 0 && inputChannelData[0]) ? inputChannelData[0] : nullptr;
    if (!inL) return;

    // Lossless 24-bit background WAV recording (dry capture for non-destructive editing)
    if (recording_.load()) {
        const juce::ScopedTryLock sl(writerLock_);
        if (sl.isLocked() && threadedWriter_) {
            const float* chans[1] = { inL };
            threadedWriter_->write(chans, numSamples);
        }
    }

    const auto mode = static_cast<MonitorMode>(monitorMode_.load());
    const float monGain = monitorGain_.load() * masterGain_.load();

    float inPk = 0.0f;
    float outPk = 0.0f;

    // Ultra-low-latency direct Dry path (zero DSP overhead, zero lookahead)
    if (mode == MonitorMode::Dry) {
        for (int i = 0; i < numSamples; ++i) {
            float x = inL[i];
            inPk = std::max(inPk, std::abs(x));
            float y = std::clamp(x * monGain, -0.99f, 0.99f);
            outPk = std::max(outPk, std::abs(y));
            if (numOutputChannels > 0) outputChannelData[0][i] = y;
            if (numOutputChannels > 1) outputChannelData[1][i] = y;
        }
        inputPeak_.store(inPk);
        masterPeak_.store(outPk);
        auto t1 = std::chrono::high_resolution_clock::now();
        double procMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
        callbackCpuMs_.store(procMs);
        double budgetMs = (static_cast<double>(numSamples) / std::max(1.0, sampleRate_)) * 1000.0;
        if (procMs > budgetMs) {
            xrunCount_.fetch_add(1);
        }
        return;
    }

    if (mode == MonitorMode::Off) {
        for (int i = 0; i < numSamples; ++i) inPk = std::max(inPk, std::abs(inL[i]));
        inputPeak_.store(inPk);
        masterPeak_.store(0.0f);
        callbackCpuMs_.store(0.0);
        return;
    }

    // FX Monitoring path (lock-free, zero allocations)
    updateEqCoefficients();

    const float sr = static_cast<float>(sampleRate_);
    const bool pEn = params_.pitchEnabled.load();
    const float pMix = pEn ? params_.pitchMix.load() * 0.01f : 0.0f;
    const float retuneMs = params_.retuneSpeedMs.load();
    const float tauSec = retuneMs <= 0.5f ? 0.0022f : std::max(0.0022f, retuneMs * 0.001f);
    const float retuneAlpha = 1.0f - std::exp(-1.0f / (tauSec * sr));
    const float hysteresisSemi = retuneMs <= 2.0f ? 0.09f : 0.14f + std::min(0.06f, retuneMs * 0.0012f);
    const float humanize = params_.humanize.load() * 0.01f;
    const float formantAmt = params_.formantPreserve.load() * 0.01f;
    const float metallicAmt = params_.metallicCharacter.load() * 0.01f;

    const bool gateEn = params_.gateEnabled.load();
    const float gateThreshLin = juce::Decibels::decibelsToGain(params_.gateThresholdDb.load());
    const float gateFloorGain = juce::Decibels::decibelsToGain(std::min(0.0f, params_.gateReductionDb.load()));
    const float gateEnvAtt = 1.0f - std::exp(-1.0f / (0.002f * sr));
    const float gateEnvRel = 1.0f - std::exp(-1.0f / (0.06f * sr));
    const float gateGAtt = 1.0f - std::exp(-1.0f / (0.004f * sr));
    const float gateGRel = 1.0f - std::exp(-1.0f / (0.11f * sr));
    const int gateHoldSamples = static_cast<int>(0.055f * sr);

    const bool satEn = params_.satEnabled.load();
    const float satDrive = params_.satDrive.load() * 0.01f;
    const float satWarmth = params_.satWarmth.load() * 0.01f;
    const float satMix = satEn ? params_.satMix.load() * 0.01f : 0.0f;
    const float satK = 1.0f + satDrive * 4.6f;
    const float satBias = 0.055f * satDrive;
    const float satBiasOff = fastTanh(satK * satBias);
    const float satInvNorm = 1.0f / std::max(0.6f, fastTanh(satK));
    const float satCoeff = std::exp((-juce::MathConstants<float>::twoPi * (2600.0f + (1.0f - satWarmth) * 9800.0f)) / sr);

    const bool deEn = params_.deEsserEnabled.load();
    const float deAmt = std::clamp(params_.deEsserAmount.load() * 0.01f, 0.0f, 1.0f);
    const float deThreshLin = juce::Decibels::decibelsToGain(params_.deEsserThresholdDb.load());
    const float deFc = std::clamp(params_.deEsserFreqHz.load(), 3500.0f, std::min(10000.0f, sr * 0.42f));
    const float deW0 = juce::MathConstants<float>::twoPi * deFc / sr;
    const float deAlpha = std::sin(deW0) / (2.0f * 1.6f);
    const float deA0Inv = 1.0f / (1.0f + deAlpha);
    const float deB0 = deAlpha * deA0Inv;
    const float deB2 = -deAlpha * deA0Inv;
    const float deA1 = (-2.0f * std::cos(deW0)) * deA0Inv;
    const float deA2 = (1.0f - deAlpha) * deA0Inv;
    const float deEnvAtt = 1.0f - std::exp(-1.0f / (0.0015f * sr));
    const float deEnvRel = 1.0f - std::exp(-1.0f / (0.045f * sr));
    const float deGAtt = 1.0f - std::exp(-1.0f / (0.002f * sr));
    const float deGRel = 1.0f - std::exp(-1.0f / (0.06f * sr));

    const bool compEn = params_.compEnabled.load();
    const float compThreshLin = juce::Decibels::decibelsToGain(params_.compThresholdDb.load());
    const float compRatio = std::max(1.0f, params_.compRatio.load());
    const float compAtt = std::exp(-1.0f / std::max(1.0f, params_.compAttackMs.load() * 0.001f * sr));
    const float compRel = std::exp(-1.0f / std::max(1.0f, params_.compReleaseMs.load() * 0.001f * sr));
    const float compMakeup = juce::Decibels::decibelsToGain(params_.compMakeupDb.load());

    const bool dEn = params_.delayEnabled.load();
    const float dMix = dEn ? params_.delayMix.load() * 0.01f * 0.85f : 0.0f;
    const float dFb = std::clamp(params_.delayFeedback.load() * 0.01f, 0.0f, 0.78f);
    const bool dPingPong = params_.delayPingPong.load();
    const float dToneHz = 1200.0f + std::clamp(params_.delayTone.load() * 0.01f, 0.0f, 1.0f) * 7000.0f;
    const float dLpAlpha = 1.0f - std::exp((-juce::MathConstants<float>::twoPi * dToneHz) / sr);
    const float dSec = std::clamp(params_.delayTimeSec.load(), 0.04f, 1.5f);
    const int dSampL = std::clamp(static_cast<int>(dSec * sr), 64, kFxDelaySize - 4);
    const int dSampR = dPingPong ? std::max(64, dSampL / 2) : dSampL;

    const float semiBlock = 12.0f * std::log2(std::max(0.5f, currentRatio_));
    const float lowComp = formantAmt > 0.01f ? std::clamp(std::pow(2.0f, (-semiBlock * 0.11f * formantAmt) / 6.0f), 0.76f, 1.30f) : 1.0f;
    const float midComp = formantAmt > 0.01f ? std::clamp(std::pow(2.0f, (-semiBlock * 0.04f * formantAmt) / 6.0f), 0.84f, 1.18f) : 1.0f;
    const float highComp = formantAmt > 0.01f ? std::clamp(std::pow(2.0f, (semiBlock * 0.06f * formantAmt) / 6.0f), 0.82f, 1.22f) : 1.0f;
    const float sheenHz = lastTargetHz_ > 65.0f ? lastTargetHz_ : lastValidHz_;
    const bool doMetallic = metallicAmt > 0.01f && sheenHz > 65.0f;
    const float targetCombDelay = doMetallic ? std::clamp(sr / sheenHz, 32.0f, static_cast<float>(kCombSize - 8)) : combDelaySmooth_;

    for (int i = 0; i < numSamples; ++i) {
        const float x = inL[i];
        inPk = std::max(inPk, std::abs(x));

        float s = hpf_.processSample(x);

        if (gateEn) {
            const float absG = std::abs(s);
            gateEnv_ += (absG - gateEnv_) * (absG > gateEnv_ ? gateEnvAtt : gateEnvRel);
            float targetG = gateFloorGain;
            if (gateEnv_ >= gateThreshLin) {
                targetG = 1.0f;
                gateHoldCtr_ = gateHoldSamples;
            } else if (gateHoldCtr_ > 0) {
                targetG = 1.0f;
                --gateHoldCtr_;
            }
            gateGain_ += (targetG - gateGain_) * (targetG > gateGain_ ? gateGAtt : gateGRel);
            s *= gateGain_;
        }

        if (pMix > 0.001f) {
            pitchDelayBuf_[static_cast<size_t>(pitchWriteIdx_)] = s;

            // Analysis-only DC block + 2-pole ~950Hz LP + 2x decimation
            const float dcY = s - lpDcPrevX_ + 0.992f * lpDcPrevY_;
            lpDcPrevX_ = s;
            lpDcPrevY_ = dcY;
            lpState1_ += lpAlpha_ * (dcY - lpState1_);
            lpState2_ += lpAlpha_ * (lpState1_ - lpState2_);
            fullEnergyAcc_ += s * s;
            lowEnergyAcc_ += lpState2_ * lpState2_;
            ++energyCount_;
            decimAcc_ += lpState2_;
            if (++decimToggle_ >= 2) {
                decimToggle_ = 0;
                dsBuf_[static_cast<size_t>(dsIdx_)] = decimAcc_ * 0.5f;
                dsIdx_ = (dsIdx_ + 1) & (kDsBufSize - 1);
                decimAcc_ = 0.0f;
            }

            if (++hopCounter_ >= 128) {
                hopCounter_ = 0;
                float conf = 0.0f;
                float hz = detectPitchHz(conf);
                lastConfidence_ = conf;
                if (hz > 0.0f) {
                    unvoicedCount_ = 0;
                    float acceptedHz = hz;
                    if (lastValidHz_ > 65.0f && voicedHold_ > 0) {
                        float semiJump = std::abs(12.0f * std::log2(hz / lastValidHz_));
                        if (semiJump > 7.5f) {
                            if (pendingJumpHz_ > 65.0f && std::abs(12.0f * std::log2(hz / pendingJumpHz_)) < 2.0f) {
                                ++pendingJumpCount_;
                            } else {
                                pendingJumpHz_ = hz;
                                pendingJumpCount_ = 1;
                            }
                            if (pendingJumpCount_ < 2) {
                                acceptedHz = lastValidHz_;
                            } else {
                                pendingJumpCount_ = 0;
                                hist0_ = hist1_ = hist2_ = acceptedHz;
                                histCount_ = 3;
                            }
                        } else {
                            pendingJumpCount_ = 0;
                        }
                    }

                    hist2_ = hist1_; hist1_ = hist0_; hist0_ = acceptedHz;
                    if (histCount_ < 3) ++histCount_;
                    float smoothHz = histCount_ >= 3 ? median3(hist0_, hist1_, hist2_) : acceptedHz;

                    lastValidHz_ = smoothHz;
                    voicedHold_ = 6;
                    updateTargetGrain(smoothHz);

                    float midi = freqToMidi(smoothHz);
                    float snapped = snapMidiToScale(midi, hysteresisSemi);
                    float tgtHz = midiToFreq(snapped);
                    lastTargetHz_ = tgtHz;
                    float cents = (midi - snapped) * 100.0f;
                    detectedHz_.store(smoothHz);
                    targetHz_.store(tgtHz);
                    centsOff_.store(cents);
                    voiced_.store(true);

                    float ratio = tgtHz / smoothHz;
                    float absCents = std::abs(cents);
                    if (humanize > 0.0f && absCents < 50.0f) {
                        float holdBoost = std::min(1.0f, static_cast<float>(noteHoldFrames_) / 16.0f);
                        float blend = (1.0f - absCents / 50.0f) * humanize * (0.48f + 0.24f * holdBoost);
                        ratio = 1.0f + (ratio - 1.0f) * (1.0f - blend);
                    }
                    targetRatio_ = std::clamp(ratio, 0.75f, 1.33f);
                } else if (voicedHold_ > 0) {
                    --voicedHold_;
                } else {
                    if (++unvoicedCount_ > 4) {
                        hasLockedMidi_ = false;
                        histCount_ = 0;
                        pendingJumpCount_ = 0;
                    }
                    voiced_.store(false);
                    lastTargetHz_ = 0.0f;
                    targetRatio_ = 1.0f;
                }
            }

            grainSamples_ += (targetGrain_ - grainSamples_) * grainSlew_;
            currentRatio_ += (targetRatio_ - currentRatio_) * retuneAlpha;

            const float gateTarget = voiced_.load() ? 1.0f : 0.0f;
            voicedGate_ += (gateTarget - voicedGate_) * (gateTarget > voicedGate_ ? gateAttack_ : gateRelease_);

            pitchPhase_ += (1.0f - currentRatio_) / grainSamples_;
            if (pitchPhase_ >= 1.0f) pitchPhase_ -= 1.0f;
            else if (pitchPhase_ < 0.0f) pitchPhase_ += 1.0f;

            float p2 = pitchPhase_ >= 0.5f ? pitchPhase_ - 0.5f : pitchPhase_ + 0.5f;
            float w1 = hannLut_[static_cast<size_t>(pitchPhase_ * kHannSize) & (kHannSize - 1)];
            float w2 = hannLut_[static_cast<size_t>(p2 * kHannSize) & (kHannSize - 1)];

            auto readLin = [&](float idx) -> float {
                int i0 = static_cast<int>(std::floor(idx));
                float f = idx - static_cast<float>(i0);
                return pitchDelayBuf_[static_cast<size_t>(i0 & (kDelaySize - 1))] * (1.0f - f)
                     + pitchDelayBuf_[static_cast<size_t>((i0 + 1) & (kDelaySize - 1))] * f;
            };

            const float alignedDry = readLin(static_cast<float>(pitchWriteIdx_) - (grainSamples_ * 0.5f + 4.0f));
            float shifted = readLin(static_cast<float>(pitchWriteIdx_) - 4.0f - pitchPhase_ * grainSamples_) * w1
                          + readLin(static_cast<float>(pitchWriteIdx_) - 4.0f - p2 * grainSamples_) * w2;

            if (formantAmt > 0.01f) {
                fLowLp_ = fLowCoeff_ * fLowLp_ + (1.0f - fLowCoeff_) * shifted;
                fMidLp_ = fMidCoeff_ * fMidLp_ + (1.0f - fMidCoeff_) * shifted;
                shifted = fLowLp_ * lowComp + (fMidLp_ - fLowLp_) * midComp + (shifted - fMidLp_) * highComp;
            }

            combDelaySmooth_ += (targetCombDelay - combDelaySmooth_) * combDelaySlew_;
            if (doMetallic && voicedGate_ > 0.02f) {
                float readPos = static_cast<float>(combWriteIdx_) - combDelaySmooth_;
                int ci0 = static_cast<int>(std::floor(readPos));
                float cf = readPos - static_cast<float>(ci0);
                float cs = combBuf_[static_cast<size_t>(ci0 & (kCombSize - 1))] * (1.0f - cf)
                         + combBuf_[static_cast<size_t>((ci0 + 1) & (kCombSize - 1))] * cf;
                float cHp = cs - combHpPrev_;
                combHpPrev_ = cs;
                combLp_ = combLp_ * 0.58f + (cs * 0.65f + cHp * 0.35f) * 0.42f;
                float combOut = combLp_ * 0.16f;
                combBuf_[static_cast<size_t>(combWriteIdx_)] = fastTanh(shifted + combOut);
                shifted += combOut * (metallicAmt * 0.22f * 2.2f) * voicedGate_;
            } else {
                combBuf_[static_cast<size_t>(combWriteIdx_)] = shifted;
            }
            combWriteIdx_ = (combWriteIdx_ + 1) & (kCombSize - 1);
            pitchWriteIdx_ = (pitchWriteIdx_ + 1) & (kDelaySize - 1);

            const float effWet = pMix * voicedGate_;
            s = alignedDry * (1.0f - effWet) + shifted * effWet;
        }

        if (satMix > 0.001f) {
            float dRaw = (fastTanh(satK * (s + satBias)) - satBiasOff) * satInvNorm;
            float d = dRaw - satDcPrevX_ + satDcCoeff_ * satDcPrevY_;
            satDcPrevX_ = dRaw;
            satDcPrevY_ = d;
            satLp_ = satCoeff * satLp_ + (1.0f - satCoeff) * d;
            s = s * (1.0f - satMix) + (satLp_ * 0.85f + d * 0.15f) * satMix;
        }

        if (deEn && deAmt > 0.001f) {
            const float bp = deB0 * s + deB2 * deBpX2_ - deA1 * deBpY1_ - deA2 * deBpY2_;
            deBpX2_ = deBpX1_;
            deBpX1_ = s;
            deBpY2_ = deBpY1_;
            deBpY1_ = bp;
            const float absBp = std::abs(bp);
            deEnv_ += (absBp - deEnv_) * (absBp > deEnv_ ? deEnvAtt : deEnvRel);
            float targetD = 1.0f;
            if (deEnv_ > deThreshLin) {
                const float ratio = 1.0f + deAmt * 5.0f;
                const float rawG = std::pow(deThreshLin / (deEnv_ + 1e-6f), 1.0f - 1.0f / ratio);
                targetD = std::max(1.0f - deAmt * 0.85f, rawG);
            }
            deGain_ += (targetD - deGain_) * (targetD < deGain_ ? deGAtt : deGRel);
            s = (s - bp) + bp * deGain_;
        }

        s = eqAir_.processSample(eqPres_.processSample(eqMid_.processSample(eqLow_.processSample(s))));

        if (compEn) {
            float absS = std::abs(s);
            compEnv_ = absS > compEnv_ ? compAtt * compEnv_ + (1.0f - compAtt) * absS
                                       : compRel * compEnv_ + (1.0f - compRel) * absS;
            float gr = compEnv_ > compThreshLin
                ? std::pow(compThreshLin / (compEnv_ + 1e-6f), 1.0f - (1.0f / compRatio))
                : 1.0f;
            s *= gr * compMakeup;
        }

        float yL = s, yR = s;
        if (dMix > 0.001f) {
            float rawL = delayL_[static_cast<size_t>((delayWriteIdx_ - dSampL) & kFxDelayMask)];
            float rawR = delayR_[static_cast<size_t>((delayWriteIdx_ - dSampR) & kFxDelayMask)];
            delayLpL_ += dLpAlpha * (rawL - delayLpL_);
            delayLpR_ += dLpAlpha * (rawR - delayLpR_);
            if (dPingPong) {
                delayL_[static_cast<size_t>(delayWriteIdx_)] = s + delayLpR_ * dFb;
                delayR_[static_cast<size_t>(delayWriteIdx_)] = delayLpL_ * dFb;
            } else {
                // Parallel L/R mono echoes with zero cross-feed
                delayL_[static_cast<size_t>(delayWriteIdx_)] = s + delayLpL_ * dFb;
                delayR_[static_cast<size_t>(delayWriteIdx_)] = s + delayLpR_ * dFb;
            }
            delayWriteIdx_ = (delayWriteIdx_ + 1) & kFxDelayMask;
            yL += delayLpL_ * dMix;
            yR += delayLpR_ * dMix;
        }

        yL = fastTanh(yL * monGain);
        yR = fastTanh(yR * monGain);
        outPk = std::max({ outPk, std::abs(yL), std::abs(yR) });

        if (numOutputChannels > 0) outputChannelData[0][i] = yL;
        if (numOutputChannels > 1) outputChannelData[1][i] = yR;
    }

    inputPeak_.store(inPk);
    masterPeak_.store(outPk);

    auto t1 = std::chrono::high_resolution_clock::now();
    double procMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
    callbackCpuMs_.store(procMs);
    double budgetMs = (static_cast<double>(numSamples) / std::max(1.0, sampleRate_)) * 1000.0;
    if (procMs > budgetMs) {
        xrunCount_.fetch_add(1);
    }
}

bool NativeAudioEngine::startWavRecording(const juce::String& filePath) {
    stopWavRecording();
    juce::File file(filePath);
    file.deleteFile();
    if (auto fos = file.createOutputStream()) {
        juce::WavAudioFormat wav;
        if (auto* writer = wav.createWriterFor(fos.release(), sampleRate_, 1, 24, {}, 0)) {
            const juce::ScopedLock sl(writerLock_);
            threadedWriter_.reset(new juce::AudioFormatWriter::ThreadedWriter(writer, writerThread_, 65536));
            lastRecordingPath_ = filePath.toStdString();
            recording_.store(true);
            return true;
        }
    }
    return false;
}

void NativeAudioEngine::stopWavRecording() {
    recording_.store(false);
    const juce::ScopedLock sl(writerLock_);
    threadedWriter_.reset();
}

std::string NativeAudioEngine::buildDevicesJson() {
    auto* obj = new juce::DynamicObject();
    obj->setProperty("type", "devices");
    obj->setProperty("currentDeviceType", deviceManager_.getCurrentAudioDeviceType());

    juce::Array<juce::var> typesArr;
    for (auto* t : deviceManager_.getAvailableDeviceTypes()) {
        typesArr.add(t->getTypeName());
    }
    obj->setProperty("deviceTypes", typesArr);

    juce::Array<juce::var> inputsArr, outputsArr, ratesArr, sizesArr;
    if (auto* curType = deviceManager_.getCurrentDeviceTypeObject()) {
        curType->scanForDevices();
        for (const auto& name : curType->getDeviceNames(true)) inputsArr.add(name);
        for (const auto& name : curType->getDeviceNames(false)) outputsArr.add(name);
    }
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        juce::AudioDeviceManager::AudioDeviceSetup setup;
        deviceManager_.getAudioDeviceSetup(setup);
        for (double sr : dev->getAvailableSampleRates()) ratesArr.add(sr);
        for (int bs : dev->getAvailableBufferSizes()) sizesArr.add(bs);
        obj->setProperty("sampleRate", dev->getCurrentSampleRate());
        obj->setProperty("bufferSize", dev->getCurrentBufferSizeSamples());
        obj->setProperty("inputDevice", setup.inputDeviceName.isNotEmpty() ? setup.inputDeviceName : dev->getName());
        obj->setProperty("outputDevice", setup.outputDeviceName.isNotEmpty() ? setup.outputDeviceName : dev->getName());
    }
    obj->setProperty("inputs", inputsArr);
    obj->setProperty("outputs", outputsArr);
    obj->setProperty("sampleRates", ratesArr);
    obj->setProperty("bufferSizes", sizesArr);
    return juce::JSON::toString(juce::var(obj), true).toStdString();
}

std::string NativeAudioEngine::buildTelemetryJson() const {
    auto* obj = new juce::DynamicObject();
    obj->setProperty("type", "telemetry");
    obj->setProperty("deviceType", deviceManager_.getCurrentAudioDeviceType());
    if (auto* dev = deviceManager_.getCurrentAudioDevice()) {
        double sr = dev->getCurrentSampleRate();
        int bs = dev->getCurrentBufferSizeSamples();
        double budgetMs = sr > 0.0 ? (static_cast<double>(bs) / sr) * 1000.0 : 2.67;
        obj->setProperty("sampleRate", sr);
        obj->setProperty("bufferSize", bs);
        obj->setProperty("inputLatencySamples", dev->getInputLatencyInSamples());
        obj->setProperty("outputLatencySamples", dev->getOutputLatencyInSamples());
        obj->setProperty("cpuLoadPercent", std::min(100.0, (callbackCpuMs_.load() / budgetMs) * 100.0));
        obj->setProperty("deviceName", dev->getName());
    }
    obj->setProperty("xruns", xrunCount_.load());
    obj->setProperty("inputPeak", inputPeak_.load());
    obj->setProperty("masterPeak", masterPeak_.load());
    obj->setProperty("detectedHz", detectedHz_.load());
    obj->setProperty("targetHz", targetHz_.load());
    obj->setProperty("centsOff", centsOff_.load());
    obj->setProperty("voiced", voiced_.load());
    obj->setProperty("recording", recording_.load());
    obj->setProperty("lastRecordingPath", juce::String(lastRecordingPath_));
    return juce::JSON::toString(juce::var(obj), true).toStdString();
}

void NativeAudioEngine::handleJsonCommand(const std::string& jsonText, std::string& replyJson) {
    juce::var parsed = juce::JSON::parse(juce::String(jsonText));
    if (!parsed.isObject()) return;
    juce::String cmd = parsed["cmd"].toString();

    if (cmd == "getDevices") {
        replyJson = buildDevicesJson();
        return;
    }

    if (cmd == "setDriver") {
        juce::String typeName = parsed["deviceType"].toString();
        if (typeName.isNotEmpty()) {
            deviceManager_.setCurrentAudioDeviceType(typeName, true);
        }
        juce::AudioDeviceManager::AudioDeviceSetup setup;
        deviceManager_.getAudioDeviceSetup(setup);
        if (parsed.hasProperty("inputDevice")) setup.inputDeviceName = parsed["inputDevice"].toString();
        if (parsed.hasProperty("outputDevice")) setup.outputDeviceName = parsed["outputDevice"].toString();
        if (parsed.hasProperty("sampleRate")) setup.sampleRate = static_cast<double>(parsed["sampleRate"]);
        if (parsed.hasProperty("bufferSize")) setup.bufferSize = static_cast<int>(parsed["bufferSize"]);
        deviceManager_.setAudioDeviceSetup(setup, true);
        replyJson = buildDevicesJson();
        return;
    }

    if (cmd == "setMonitor") {
        juce::String mode = parsed["mode"].toString();
        if (mode == "off") monitorMode_.store(0);
        else if (mode == "dry") monitorMode_.store(1);
        else if (mode == "wet") monitorMode_.store(2);
        if (parsed.hasProperty("gain")) monitorGain_.store(static_cast<float>(parsed["gain"]));
        if (parsed.hasProperty("masterGain")) masterGain_.store(static_cast<float>(parsed["masterGain"]));
        return;
    }

    if (cmd == "setVocalChain") {
        params_.fxEnabled.store(static_cast<bool>(parsed.getProperty("fxEnabled", true)));
        if (parsed.hasProperty("bpm")) params_.bpm.store(static_cast<float>(parsed["bpm"]));
        auto p = parsed["pitch"];
        if (p.isObject()) {
            params_.pitchEnabled.store(static_cast<bool>(p.getProperty("enabled", true)));
            params_.retuneSpeedMs.store(static_cast<float>(p.getProperty("retuneSpeedMs", 16.0)));
            params_.humanize.store(static_cast<float>(p.getProperty("humanize", 28.0)));
            params_.pitchMix.store(static_cast<float>(p.getProperty("mix", 100.0)));
            params_.formantPreserve.store(static_cast<float>(p.getProperty("formantPreserve", 92.0)));
            params_.metallicCharacter.store(static_cast<float>(p.getProperty("metallicCharacter", 18.0)));
            if (p["scaleMask"].isArray() && p["scaleMask"].size() == 12) {
                for (int i = 0; i < 12; ++i) params_.scaleMask[static_cast<size_t>(i)].store(static_cast<int>(p["scaleMask"][i]));
            }
        }
        auto g = parsed["gate"];
        if (g.isObject()) {
            params_.gateEnabled.store(static_cast<bool>(g.getProperty("enabled", false)));
            params_.gateThresholdDb.store(static_cast<float>(g.getProperty("thresholdDb", -42.0)));
            params_.gateReductionDb.store(static_cast<float>(g.getProperty("reductionDb", -30.0)));
        }
        auto s = parsed["saturation"];
        if (s.isObject()) {
            params_.satEnabled.store(static_cast<bool>(s.getProperty("enabled", true)));
            params_.satDrive.store(static_cast<float>(s.getProperty("drive", 22.0)));
            params_.satWarmth.store(static_cast<float>(s.getProperty("warmth", 72.0)));
            params_.satMix.store(static_cast<float>(s.getProperty("mix", 28.0)));
        }
        auto de = parsed["deEsser"];
        if (de.isObject()) {
            params_.deEsserEnabled.store(static_cast<bool>(de.getProperty("enabled", false)));
            params_.deEsserThresholdDb.store(static_cast<float>(de.getProperty("thresholdDb", -22.0)));
            params_.deEsserAmount.store(static_cast<float>(de.getProperty("amount", 45.0)));
            params_.deEsserFreqHz.store(static_cast<float>(de.getProperty("frequencyHz", 6500.0)));
        }
        auto eq = parsed["eq"];
        if (eq.isObject()) {
            params_.eqEnabled.store(static_cast<bool>(eq.getProperty("enabled", true)));
            params_.highPassHz.store(static_cast<float>(eq.getProperty("highPassHz", 85.0)));
            params_.lowGainDb.store(static_cast<float>(eq.getProperty("lowGainDb", -0.5)));
            params_.midGainDb.store(static_cast<float>(eq.getProperty("midGainDb", -2.5)));
            params_.presenceGainDb.store(static_cast<float>(eq.getProperty("presenceGainDb", 2.2)));
            params_.airGainDb.store(static_cast<float>(eq.getProperty("airGainDb", 2.0)));
            eqDirty_.store(true);
        }
        auto c = parsed["compressor"];
        if (c.isObject()) {
            params_.compEnabled.store(static_cast<bool>(c.getProperty("enabled", true)));
            params_.compThresholdDb.store(static_cast<float>(c.getProperty("thresholdDb", -18.0)));
            params_.compRatio.store(static_cast<float>(c.getProperty("ratio", 3.6)));
            params_.compAttackMs.store(static_cast<float>(c.getProperty("attackMs", 12.0)));
            params_.compReleaseMs.store(static_cast<float>(c.getProperty("releaseMs", 140.0)));
            params_.compMakeupDb.store(static_cast<float>(c.getProperty("makeupDb", 3.0)));
        }
        auto r = parsed["reverb"];
        if (r.isObject()) {
            params_.reverbEnabled.store(static_cast<bool>(r.getProperty("enabled", true)));
            params_.reverbDecaySec.store(static_cast<float>(r.getProperty("decaySec", 1.55)));
            params_.reverbPreDelayMs.store(static_cast<float>(r.getProperty("preDelayMs", 28.0)));
            params_.reverbDamping.store(static_cast<float>(r.getProperty("damping", 62.0)));
            params_.reverbMix.store(static_cast<float>(r.getProperty("mix", 18.0)));
        }
        auto d = parsed["delay"];
        if (d.isObject()) {
            params_.delayEnabled.store(static_cast<bool>(d.getProperty("enabled", true)));
            params_.delayFeedback.store(static_cast<float>(d.getProperty("feedback", 24.0)));
            params_.delayTone.store(static_cast<float>(d.getProperty("tone", 46.0)));
            params_.delayPingPong.store(static_cast<bool>(d.getProperty("pingPong", true)));
            params_.delayMix.store(static_cast<float>(d.getProperty("mix", 12.0)));
            if (d.hasProperty("timeSec")) {
                params_.delayTimeSec.store(std::clamp(static_cast<float>(d["timeSec"]), 0.04f, 1.5f));
            }
        }
        return;
    }

    if (cmd == "recordStart") {
        auto dir = juce::File::getSpecialLocation(juce::File::userDocumentsDirectory).getChildFile("CadenceRecordings");
        dir.createDirectory();
        auto fname = "take_" + juce::String(juce::Time::currentTimeMillis()) + ".wav";
        startWavRecording(dir.getChildFile(fname).getFullPathName());
        return;
    }

    if (cmd == "recordStop") {
        stopWavRecording();
        replyJson = buildTelemetryJson();
        return;
    }

    if (cmd == "resetStats") {
        xrunCount_.store(0);
    }
}
