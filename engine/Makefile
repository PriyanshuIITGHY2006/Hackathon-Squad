CXX      ?= g++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra -Wno-unused-parameter -pipe
BIN      := ../bin
WEB      := ../web

TARGETS := $(BIN)/mwis_engine $(BIN)/mwis_exact

# WebAssembly build for the browser version of the workbench (GitHub Pages).
# Uses Zig's bundled clang and WASI libc++:  pip install ziglang
ZIGCXX    ?= python3 -m ziglang c++
WASMFLAGS := -target wasm32-wasi -O2 -s -std=c++17 -fno-exceptions \
             -D_WASI_EMULATED_SIGNAL -lwasi-emulated-signal
WASM      := $(WEB)/mwis_engine.wasm $(WEB)/mwis_exact.wasm

all: $(TARGETS)

$(BIN):
	mkdir -p $(BIN)

$(BIN)/mwis_engine: mwis_engine.cpp | $(BIN)
	$(CXX) $(CXXFLAGS) -o $@ $<

$(BIN)/mwis_exact: mwis_exact.cpp | $(BIN)
	$(CXX) $(CXXFLAGS) -o $@ $<

wasm: $(WASM)

$(WEB)/%.wasm: %.cpp
	$(ZIGCXX) $(WASMFLAGS) -o $@ $<

clean:
	rm -f $(TARGETS) $(WASM)

.PHONY: all wasm clean
