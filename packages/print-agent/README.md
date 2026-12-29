# Cherry Local Print Agent

Zero-dependency, open-source (AGPL-3.0) local thermal print bridge for Cherry WMS packing stations.

Runs on the packing PC at `http://127.0.0.1:19100` and forwards raw ZPL / PDF shipping labels directly to:
1. **LAN Thermal Printers** via raw TCP `:9100` (Zebra, Honeywell, TSC, Rollo Ethernet — RFC1918 private LAN & localhost only).
2. **USB / OS Spooler Printers** via CUPS (`lp -o raw`) on Linux/macOS or Windows spooler (`print /D:...`).

## Quick Start

```bash
# On the packing workstation (Node.js 18+):
node packages/print-agent/index.mjs

# Optional environment variables:
# PRINT_AGENT_PORT=19100
# PRINT_AGENT_TOKEN=your-workstation-secret
# PRINT_AGENT_ALLOWED_ORIGINS=https://wms.example.com
# PRINT_AGENT_ALLOWED_PORTS=9100-9109
```

Then open **Print Logs & Printer Settings → Printer Settings** in Cherry WMS, select **Cherry Local Print Agent** (or **Auto**), and click **Test Connection**.
