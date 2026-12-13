CXX      ?= g++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra -Wno-unused-parameter -pipe
BIN      := ../bin

TARGETS := $(BIN)/mwis_engine $(BIN)/mwis_exact

all: $(TARGETS)

$(BIN):
	mkdir -p $(BIN)

$(BIN)/mwis_engine: mwis_engine.cpp | $(BIN)
	$(CXX) $(CXXFLAGS) -o $@ $<

$(BIN)/mwis_exact: mwis_exact.cpp | $(BIN)
	$(CXX) $(CXXFLAGS) -o $@ $<

clean:
	rm -f $(TARGETS)

.PHONY: all clean
