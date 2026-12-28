cmake_minimum_required(VERSION 3.22)
project(CadenceEngine VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Optional: pass -DCADENCE_ASIO_SDK_DIR="C:/SDKs/asiosdk" to enable Steinberg ASIO support
set(CADENCE_ASIO_SDK_DIR "" CACHE PATH "Path to Steinberg ASIO SDK root (optional)")

include(FetchContent)
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 8.0.4
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(JUCE)

juce_add_console_app(CadenceEngine
    PRODUCT_NAME "CadenceEngine"
    COMPANY_NAME "Cadence Studio"
)

target_sources(CadenceEngine PRIVATE
    Source/Main.cpp
    Source/LocalWsServer.cpp
    Source/AudioEngine.cpp
)

target_include_directories(CadenceEngine PRIVATE Source)

target_compile_definitions(CadenceEngine PRIVATE
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_WASAPI=1
    JUCE_DIRECTSOUND=0
    JUCE_STRICT_REFCOUNTEDPOINTER=1
)

if(WIN32)
    target_compile_definitions(CadenceEngine PRIVATE JUCE_WASAPI_EXCLUSIVE=1)
    target_link_libraries(CadenceEngine PRIVATE ws2_32)
endif()

if(CADENCE_ASIO_SDK_DIR)
    message(STATUS "Enabling ASIO support from: ${CADENCE_ASIO_SDK_DIR}")
    target_compile_definitions(CadenceEngine PRIVATE JUCE_ASIO=1)
    target_include_directories(CadenceEngine PRIVATE "${CADENCE_ASIO_SDK_DIR}/common")
else()
    message(STATUS "ASIO SDK not specified; building with WASAPI Exclusive + Shared.")
    target_compile_definitions(CadenceEngine PRIVATE JUCE_ASIO=0)
endif()

target_link_libraries(CadenceEngine PRIVATE
    juce::juce_audio_basics
    juce::juce_audio_devices
    juce::juce_audio_formats
    juce::juce_audio_utils
    juce::juce_core
    juce::juce_dsp
    juce::juce_events
PUBLIC
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags
)
