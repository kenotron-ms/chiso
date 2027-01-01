#!/usr/bin/env python3
"""Keep the streamed Chromium app borderless, including after fullscreen exits."""
from pathlib import Path
import xml.etree.ElementTree as ET

namespace = 'http://openbox.org/3.4/rc'
ET.register_namespace('', namespace)
tree = ET.parse('/etc/xdg/openbox/rc.xml')
root = tree.getroot()
applications = root.find(f'{{{namespace}}}applications')
if applications is None:
    applications = ET.SubElement(root, f'{{{namespace}}}applications')
rule = ET.SubElement(applications, f'{{{namespace}}}application', {'class': 'Chromium', 'type': 'normal'})
ET.SubElement(rule, f'{{{namespace}}}decor').text = 'no'
ET.SubElement(rule, f'{{{namespace}}}maximized').text = 'yes'
destination = Path.home() / '.config/openbox/rc.xml'
destination.parent.mkdir(parents=True, exist_ok=True)
tree.write(destination, encoding='utf-8', xml_declaration=True)
