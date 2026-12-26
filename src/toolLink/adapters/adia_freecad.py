# ADIA design link, adapter protocol 1 for FreeCAD 0.21 or newer, run by freecadcmd.
# (Not named freecad.py: FreeCAD runs a script as a module of that name, and "freecad" is already a package of its own.)
# Started with the environment variables ADIA_REQUEST and ADIA_RESPONSE. Request text is only used as data.
import json
import math
import os
import re
import shutil
import tempfile
import zipfile

import FreeCAD as App
import Part

DEFAULT_MATERIAL = '7f9fd73b-50c9-41d8-b7b2-575a030c1eeb'  # FreeCAD's "Default" (density 1 kg/m3): not a material
BUILT_IN = ('Mass', 'Volume', 'SurfaceArea', 'CenterOfMassX', 'CenterOfMassY', 'CenterOfMassZ')
NEEDS_DENSITY = ('Mass', 'CenterOfMassX', 'CenterOfMassY', 'CenterOfMassZ')


class Failure(Exception):
    def __init__(self, code, message):
        Exception.__init__(self, message)
        self.code = code


# ---- objects that make up the product -----------------------------------------------------------

def is_container(o):
    return o.isDerivedFrom('App::Part') or o.isDerivedFrom('App::DocumentObjectGroup') or o.TypeId == 'App::LinkGroup'


def is_link(o):
    return o.TypeId in ('App::Link', 'App::LinkElement')


def children(o):
    return list(o.ElementList if o.TypeId == 'App::LinkGroup' else o.Group)


def parent(o):
    return o.getParentGeoFeatureGroup() or o.getParentGroup()


def inside_body(o):
    group = o.getParentGeoFeatureGroup()
    return group is not None and group.isDerivedFrom('Part::BodyBase')


def has_solids(o):
    try:
        return bool(Part.getShape(o).Solids)
    except Exception:
        return False


def links_to(x, o):
    """True when x is built from the geometry of o (not when it only refers to it in an expression or attaches to it)."""
    for name in x.PropertiesList:
        if name in ('AttachmentSupport', 'Support', 'MapSupport') or not x.getTypeIdOfProperty(name).startswith('App::PropertyLink'):
            continue
        value = getattr(x, name)
        items = value if isinstance(value, (list, tuple)) else [value]
        for item in items:
            if isinstance(item, tuple):
                item = item[0]
            if item == o:
                return True
    return False


def consumed(o):
    """The object is an ingredient of another solid (base of a cut, fuse, array, clone ...)."""
    return any(not is_container(x) and not is_link(x) and links_to(x, o) and has_solids(x) for x in o.InList)


def link_templates(doc):
    """Originals that links show elsewhere; counting them too would count them twice."""
    templates = {}
    for o in doc.Objects:
        if is_link(o):
            target = o.getLinkedObject()
            if target is not None and target != o and target.Document == doc:
                templates[target.Name] = (target, o)
    for target, link in templates.values():
        item = target
        visible = True
        while item is not None:
            visible = visible and bool(getattr(item, 'Visibility', True))
            item = parent(item)
        if visible:
            raise Failure('TOOL_ERROR', 'It is ambiguous what belongs to the product: "%s" is shown by the link "%s" and is visible '
                          'itself. Hide "%s", or ask for the value of one object, for example %s.Mass' % (target.Label, link.Label, target.Label, link.Name))
    return set(templates)


def walk(root, sub, o, skip, found, seen=0):
    if seen > 40:
        raise Failure('TOOL_ERROR', 'The document structure is too deep or goes in a circle')
    if is_link(o):
        target = o.getLinkedObject()
        if target is None or target == o:
            raise Failure('TOOL_ERROR', 'The link "%s" is broken: its object is missing' % o.Label)
        if getattr(o, 'ElementCount', 0) == 0 and is_container(target):
            for child in children(target):
                walk(root, sub + child.Name + '.', child, set(), found, seen + 1)
            return
        add_leaf(root, sub, o, target, found)
    elif is_container(o):
        for child in children(o):
            walk(root, sub + child.Name + '.', child, skip, found, seen + 1)
    elif o.Name not in skip and not inside_body(o) and not consumed(o):
        add_leaf(root, sub, o, o, found)


def add_leaf(root, sub, o, material_of, found):
    shape = Part.getShape(root, sub)
    if shape.isNull() or not shape.Solids:
        return
    found.append((o, material_of, shape.Solids))


def product(doc, only=None):
    found = []
    if only is not None:
        chain = []
        item = only
        while parent(item) is not None:
            chain.insert(0, item.Name)
            item = parent(item)
        sub = ''.join(name + '.' for name in chain)
        if is_link(only) or is_container(only):
            walk(item, sub, only, set(), found)
        else:
            add_leaf(item, sub, only, only, found)
    else:
        skip = link_templates(doc)
        for o in doc.Objects:
            if parent(o) is None and (o.isDerivedFrom('App::GeoFeature') or is_container(o) or is_link(o)):
                walk(o, '', o, skip, found)
    if not found:
        raise Failure('NO_VALUE', 'There is no solid body in %s' % (only.Label if only is not None else 'the document'))
    return found


def density_of(o):
    """kg/mm3 of the object's material, or None."""
    material = getattr(o, 'ShapeMaterial', None)
    if material is None or str(getattr(material, 'UUID', '')) == DEFAULT_MATERIAL or material.Name == 'Default':
        return None
    value = None
    try:
        value = material.getPhysicalValue('Density')
    except Exception:
        try:
            value = material.PhysicalProperties.get('Density')
        except Exception:
            value = None
    if value is None or value == '':
        return None
    quantity = App.Units.Quantity(str(value))
    number = quantity.Value
    if tuple(quantity.Unit.Signature)[:2] != (-3, 1) or not math.isfinite(number) or number <= 0:
        return None
    return number


def mass_properties(doc, wanted, only, messages):
    found = product(doc, only)
    hidden = sorted({o.Label for o, _, _ in found if not getattr(o, 'Visibility', True)})
    if hidden:
        messages.append('Hidden objects are counted too: ' + ', '.join(hidden))
    volume = sum(s.Volume for _, _, solids in found for s in solids)
    result = {'Volume': (volume * 1e-9, 'm³'), 'SurfaceArea': (sum(s.Area for _, _, solids in found for s in solids) * 1e-6, 'm²')}
    if any(name in NEEDS_DENSITY for name in wanted):
        without = sorted({o.Label for o, source, _ in found if density_of(source) is None})
        if without:
            raise Failure('NO_VALUE', 'No mass: these have no material with a density: %s. Give them a material in FreeCAD (no density is assumed)' % ', '.join(without))
        mass = 0.0
        moment = App.Vector(0, 0, 0)
        for _, source, solids in found:
            density = density_of(source)
            for solid in solids:
                mass += solid.Volume * density
                moment += solid.CenterOfMass * (solid.Volume * density)
        result['Mass'] = (mass, 'kg')
        centre = moment * (1.0 / mass)
        for axis in 'xyz':
            result['CenterOfMass' + axis.upper()] = (getattr(centre, axis) * 1e-3, 'm')
    return result


# ---- properties and spreadsheet aliases -----------------------------------------------------------

def find_object(doc, name):
    o = doc.getObject(name)
    if o is not None:
        return o
    matches = doc.getObjectsByLabel(name)
    if len(matches) > 1:
        raise Failure('NO_VALUE', 'Several objects are called "%s"; use the internal name' % name)
    return matches[0] if matches else None


# A named dimension of a sketch is written "<Sketch>.Constraints.<name>".
CONSTRAINT = 'Constraints.'
DIMENSIONS = ('Distance', 'DistanceX', 'DistanceY', 'Radius', 'Diameter', 'Angle')


def constraint_of(o, prop):
    """The index of the named dimension of a sketch that prop stands for, or None."""
    if not prop.startswith(CONSTRAINT) or not o.isDerivedFrom('Sketcher::SketchObject'):
        return None
    for index, c in enumerate(o.Constraints):
        if c.Name == prop[len(CONSTRAINT):] and c.Type in DIMENSIONS:
            return index
    return None


def split_name(doc, name):
    if '.' not in name:
        return None, name
    head, tail = name.rsplit('.', 1)
    if '.' + CONSTRAINT in name:
        head, tail = name.split('.' + CONSTRAINT, 1)
        tail = CONSTRAINT + tail
    o = find_object(doc, head)
    if o is None:
        raise Failure('NO_VALUE', 'There is no object "%s" in the document' % head)
    return o, tail


def alias_cell(o, prop):
    if o.isDerivedFrom('Spreadsheet::Sheet'):
        return o.getCellFromAlias(prop) or None
    return None


def si_unit(signature):
    names = ('m', 'kg', 's', 'A', 'K', 'mol', 'cd', 'rad')
    power = {2: '²', 3: '³'}
    top, bottom = [], []
    for name, exponent in zip(names, signature):
        if exponent:
            text = name + (power.get(abs(exponent), '^%d' % abs(exponent)) if abs(exponent) != 1 else '')
            (top if exponent > 0 else bottom).append(text)
    if not bottom:
        return '*'.join(top)
    return ('*'.join(top) or '1') + '/' + '/'.join(bottom)


def si_factor(signature):
    """SI value of 1 internal FreeCAD unit (mm, kg, s, A, K, mol, cd, deg)."""
    return 1e-3 ** signature[0] * (math.pi / 180) ** signature[7]


def read_property(doc, o, prop):
    if alias_cell(o, prop):
        return o.get(prop)
    if constraint_of(o, prop) is not None:
        return o.getDatum(prop[len(CONSTRAINT):])
    if prop in o.PropertiesList:
        return getattr(o, prop)
    raise Failure('NO_VALUE', '"%s" has no property or alias "%s"' % (o.Label, prop))


def number_of(value, name):
    if isinstance(value, App.Units.Quantity):
        signature = tuple(value.Unit.Signature)
        return value.Value * si_factor(signature), si_unit(signature)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value), ''
    raise Failure('NO_VALUE', '%s is not a number' % name)


def output(doc, name, cache, messages, wanted):
    o, prop = split_name(doc, name)
    if prop in BUILT_IN and (o is None or (prop not in o.PropertiesList and not alias_cell(o, prop))):
        key = o.Name if o is not None else ''
        if key not in cache:
            names = [w.rsplit('.', 1)[-1] for w in wanted if (w.rsplit('.', 1)[0] if '.' in w else '') == (w.rsplit('.', 1)[0] if '.' in name else '') or '.' not in w]
            cache[key] = mass_properties(doc, names, o, messages)
        return cache[key][prop]
    if o is None:
        raise Failure('NO_VALUE', 'Unknown name "%s": use Mass, Volume, SurfaceArea, CenterOfMassX/Y/Z or <Object>.<property or alias>' % name)
    return number_of(read_property(doc, o, prop), name)


def wanted_internal(value, unit, signature, name):
    """The value of the model in FreeCAD's internal unit of a quantity with this signature."""
    text = unit.replace('²', '^2').replace('³', '^3').replace('·', '*').replace('°', 'deg')
    if not text:
        raise Failure('TOOL_ERROR', '%s is a physical quantity in the design but the model value has no unit' % name)
    if not re.match(r'^[A-Za-zµ0-9^*/() -]{1,60}$', text):
        raise Failure('TOOL_ERROR', 'Unknown unit "%s"' % unit)
    one = App.Units.Quantity('1 ' + text)
    if tuple(one.Unit.Signature) != signature:
        raise Failure('TOOL_ERROR', 'The unit "%s" does not fit %s' % (unit, name))
    return value * one.Value


def same(a, b):
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)


def plan_inputs(doc, inputs):
    """What must be written; nothing is changed here."""
    writes = []
    for item in inputs:
        name, value, unit = item['name'], float(item['value']), item.get('unit') or ''
        o, prop = split_name(doc, name)
        if o is None:
            raise Failure('TOOL_ERROR', '"%s" cannot be set: use <Object>.<property or spreadsheet alias>' % name)
        cell = alias_cell(o, prop)
        current = read_property(doc, o, prop)
        if cell:
            content = str(o.getContents(cell))
            if not re.match(r"^\s*=?\s*'?\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*[^\d\s+*()<>=.,;]*(\^\d)?\s*$", content):
                raise Failure('TOOL_ERROR', '%s is computed in the spreadsheet (%s); it cannot be set' % (name, content))
        else:
            if any(path.lstrip('.') == prop for path, _ in o.ExpressionEngine):
                raise Failure('TOOL_ERROR', '%s is computed by an expression; it cannot be set' % name)
            index = constraint_of(o, prop)
            if not o.getDriving(index) if index is not None else 'ReadOnly' in o.getEditorMode(prop):
                raise Failure('TOOL_ERROR', '%s is read-only' % name)
        if isinstance(current, App.Units.Quantity) and tuple(current.Unit.Signature) != (0,) * len(current.Unit.Signature):
            signature = tuple(current.Unit.Signature)
            internal = wanted_internal(value, unit, signature, name)
            if not same(internal, current.Value):
                new = App.Units.Quantity(current)
                new.Value = internal
                shown = '%s %s' % (current.Value * si_factor(signature), si_unit(signature))
                writes.append((o, prop, cell, new, '%s is %s in the design and %s %s in the model' % (name, shown, value, unit)))
        elif isinstance(current, (int, float, App.Units.Quantity)) and not isinstance(current, bool):
            if unit not in ('', '1', 'one'):
                raise Failure('TOOL_ERROR', '%s is a plain number in the design; the model value has the unit "%s"' % (name, unit))
            number = current.Value if isinstance(current, App.Units.Quantity) else current
            if not same(value, float(number)):
                if isinstance(current, int):
                    if value != int(value):
                        raise Failure('TOOL_ERROR', '%s takes whole numbers only' % name)
                    value = int(value)
                writes.append((o, prop, cell, value, '%s is %s in the design and %s in the model' % (name, number, value)))
        else:
            raise Failure('TOOL_ERROR', '%s is not a number and cannot be set' % name)
    return writes


# ---- document ---------------------------------------------------------------------------------------

def recompute(doc):
    for o in doc.Objects:
        o.touch()
    doc.recompute()
    broken = [o.Label for o in doc.Objects if 'Invalid' in o.State or 'Error' in o.State]
    if broken:
        raise Failure('TOOL_ERROR', 'The design does not recompute: errors in %s' % ', '.join(broken))


def stamp(file):
    """What tells one saved state of a file from another."""
    info = os.stat(file)
    return info.st_mtime_ns, info.st_size, info.st_ino


def save(doc, file, opened):
    """
    Saves over the state that was opened, and only over that one: the designer may have saved in the meantime, and that work
    must not be lost. So a copy is written beside the file and takes its place after the check.
    A save without the graphical interface drops the view settings, so they are put back.
    """
    target = os.path.realpath(file)
    folder = tempfile.mkdtemp(prefix='.adia-', dir=os.path.dirname(target))
    copy = os.path.join(folder, 'copy.FCStd')
    try:
        doc.saveCopy(copy)
        with zipfile.ZipFile(target) as before, zipfile.ZipFile(copy) as after:
            present = set(after.namelist())
            lost = [(name, before.read(name)) for name in before.namelist() if name not in present] if 'GuiDocument.xml' not in present else []
        if lost:
            with zipfile.ZipFile(copy, 'a', zipfile.ZIP_DEFLATED) as after:
                for name, data in lost:
                    after.writestr(name, data)
        shutil.copymode(target, copy)
        if stamp(target) != opened:
            raise Failure('DESIGN_CHANGED', 'The design was saved by someone else at the same moment; ADIA wrote nothing')
        os.replace(copy, target)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def files_of(file):
    files = [file]
    for d in App.listDocuments().values():
        if d.FileName and os.path.abspath(d.FileName) != os.path.abspath(file):
            files.append(os.path.abspath(d.FileName))
    return files


def names_of(doc, messages):
    names = []

    def add(name, label, value, unit, can_set):
        if math.isfinite(value):
            names.append({'name': name, 'label': label, 'value': value, 'unit': unit, 'canSet': can_set})

    for wanted in (['Volume', 'SurfaceArea'], list(NEEDS_DENSITY)):
        try:
            values = mass_properties(doc, wanted, None, messages)
            for key in wanted:
                add(key, key, values[key][0], values[key][1], False)
        except Failure as failure:
            messages.append(str(failure))
    for o in doc.Objects:
        if o.isDerivedFrom('Spreadsheet::Sheet'):
            props = [o.getAlias(cell) for cell in o.getUsedCells() if o.getAlias(cell)]
        else:
            computed = {path.lstrip('.') for path, _ in o.ExpressionEngine}
            props = [p for p in o.PropertiesList if o.getTypeIdOfProperty(p) in (
                'App::PropertyLength', 'App::PropertyDistance', 'App::PropertyAngle', 'App::PropertyQuantity', 'App::PropertyFloat',
                'App::PropertyInteger') and p not in computed and not p.startswith(('MapPath', '_'))]
        for prop in props:
            try:
                value, unit = number_of(read_property(doc, o, prop), prop)
            except Failure:
                continue
            add('%s.%s' % (o.Name, prop), '%s: %s' % (o.Label, prop), value, unit, True)
        if o.isDerivedFrom('Sketcher::SketchObject'):
            computed = {path.lstrip('.') for path, _ in o.ExpressionEngine}
            for index, c in enumerate(o.Constraints):
                if not c.Name or c.Type not in DIMENSIONS:
                    continue
                prop = CONSTRAINT + c.Name
                try:
                    value, unit = number_of(o.getDatum(c.Name), c.Name)
                except Exception:  # one that cannot be read leaves the rest of the list
                    continue
                add('%s.%s' % (o.Name, prop), '%s: %s' % (o.Label, c.Name), value, unit,
                    o.getDriving(index) and prop not in computed)
    return names


def feedback(doc, items):
    changed = False
    for item in items:
        key = 'ADIA_' + re.sub(r'\W', '_', item['name'], flags=re.ASCII)
        label = 'ADIA ' + item['name']
        if key not in doc.PropertiesList:
            doc.addProperty('App::PropertyString', key, 'ADIA', label)
        if getattr(doc, key) != item['text']:
            setattr(doc, key, item['text'])
            changed = True
    return changed


def handle(request):
    file = request['file']
    action = request['action']
    if request.get('configuration'):
        raise Failure('BAD_REQUEST', 'FreeCAD documents have no configurations')
    if not os.path.isfile(file):
        raise Failure('FILE_MISSING', 'No such file: %s' % file)
    opened = stamp(os.path.realpath(file))
    doc = App.openDocument(file)
    messages = []
    reply = {'ok': True, 'toolVersion': 'FreeCAD ' + '.'.join(App.Version()[:3]), 'messages': messages, 'changed': False}
    if action == 'feedback':
        if not request.get('change'):
            raise Failure('CHANGE_NOT_APPROVED', 'Changing this design has not been allowed')
        if feedback(doc, request['items']):
            save(doc, file, opened)
            reply['changed'] = True
        return reply
    recompute(doc)
    if action == 'names':
        reply['names'] = names_of(doc, messages)
        return reply
    if action != 'run':
        raise Failure('BAD_REQUEST', 'Unknown action')
    writes = plan_inputs(doc, request['inputs'])
    if writes:
        if not request.get('change'):
            raise Failure('CHANGE_NOT_APPROVED', '; '.join(w[4] for w in writes))
        for o, prop, cell, new, _ in writes:
            if cell:
                o.set(cell, str(new) if not isinstance(new, App.Units.Quantity) else '%.17g %s' % (new.Value, str(new.Unit).split()[1]))
            elif constraint_of(o, prop) is not None:
                o.setDatum(prop[len(CONSTRAINT):], new)
            else:
                setattr(o, prop, new)
        recompute(doc)
        if plan_inputs(doc, request['inputs']):
            raise Failure('TOOL_ERROR', 'The design did not take the values of the model; nothing was saved')
    wanted = [item['name'] for item in request['outputs']]
    values, problems, cache = [], [], {}
    for name in wanted:
        try:
            value, unit = output(doc, name, cache, messages, wanted)
            if not math.isfinite(value):
                raise Failure('NO_VALUE', '%s is not a finite number' % name)
            values.append({'name': name, 'value': value, 'unit': unit})
        except Failure as failure:
            problems.append('%s: %s' % (name, failure))
    if problems:
        raise Failure('NO_VALUE', 'No value for ' + '; '.join(problems))
    if writes:
        save(doc, file, opened)
        reply['changed'] = True
    reply['values'] = values
    reply['files'] = files_of(file)
    return reply


def main():
    try:
        with open(os.environ['ADIA_REQUEST'], encoding='utf-8') as source:
            request = json.load(source)
        response = handle(request)
    except Failure as failure:
        response = {'ok': False, 'code': failure.code, 'message': str(failure)}
    except BaseException as error:  # anything else: report it, never a value
        response = {'ok': False, 'code': 'TOOL_ERROR', 'message': 'FreeCAD: %s' % error}
    with open(os.environ['ADIA_RESPONSE'], 'w', encoding='utf-8') as target:
        json.dump(response, target, allow_nan=False)


main()
