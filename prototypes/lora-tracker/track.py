"""Export one assigned Meshtastic runner's latest position for Google Earth."""

import argparse
import math
import os
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path


def write_map(path, bib, chip, lat, lon, timestamp):
    root = ET.Element("kml", xmlns="http://www.opengis.net/kml/2.2")
    marker = ET.SubElement(root, "Placemark")
    ET.SubElement(marker, "name").text = f"Bib {bib}"
    ET.SubElement(marker, "description").text = f"Chip {chip} | Last fix {timestamp}"
    point = ET.SubElement(marker, "Point")
    ET.SubElement(point, "coordinates").text = f"{lon:.7f},{lat:.7f},0"
    temporary = path.with_suffix(".tmp")
    ET.ElementTree(root).write(temporary, encoding="utf-8", xml_declaration=True)
    os.replace(temporary, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true")
    mode.add_argument("--port", help="USB radio serial port, for example COM5")
    parser.add_argument("--node", help="Runner's Meshtastic ID including !")
    parser.add_argument("--bib", required=True)
    parser.add_argument("--chip", required=True)
    args = parser.parse_args()
    if args.port and not args.node:
        parser.error("--port requires --node")
    path = Path("demo-runner.kml" if args.demo else "runner.kml").resolve()
    latest = 0

    def receive(packet, interface=None):
        nonlocal latest
        if packet.get("fromId") != args.node:
            return
        pos = packet.get("decoded", {}).get("position", {})
        try:
            lat = int(pos["latitudeI"]) / 1e7
            lon = int(pos["longitudeI"]) / 1e7
            stamp = int(pos["time"])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180 and latest < stamp):
                return
            when = datetime.fromtimestamp(stamp, timezone.utc).isoformat()
        except (ValueError, KeyError, TypeError, OverflowError, OSError):
            return
        write_map(path, args.bib, args.chip, lat, lon, when)
        latest = stamp
        print(f"Bib {args.bib} | {lat:.7f}, {lon:.7f} | {when}", flush=True)

    print(f"Waiting for positions. Map output: {path}", flush=True)
    if args.demo:
        args.node = "!demo"
        for step in range(3):
            receive({"fromId": args.node, "decoded": {"position": {
                "latitudeI": 81500000 + step * 1000, "longitudeI": 1251300000,
                "time": math.floor(time.time())}}})
            if step < 2:
                time.sleep(2)
        return
    from meshtastic.serial_interface import SerialInterface
    from pubsub import pub

    pub.subscribe(receive, "meshtastic.receive.position")
    radio = SerialInterface(devPath=args.port)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        radio.close()


if __name__ == "__main__":
    main()
