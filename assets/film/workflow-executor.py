# Trusted bounded executor. Never evaluate strings from plans; never enable blend auto-execution.
import bpy, json, sys, os, math, time, resource
from mathutils import Vector
p, out = sys.argv[sys.argv.index('--')+1:]
plan=json.load(open(p)); start=time.monotonic(); usage0=resource.getrusage(resource.RUSAGE_SELF)
if plan['input']:
    bpy.ops.wm.open_mainfile(filepath=plan['input'], load_ui=False, use_scripts=False)
else:
    bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
scene=bpy.context.scene
if len(scene.objects)>256: raise ValueError('Project exceeds object budget')

def subdivide(obj, levels):
    if obj.modifiers or obj.data.users != 1:
        raise ValueError('Subdivision requires a unique mesh with no existing modifiers')
    mesh = obj.data
    vertices, edges, corners = len(mesh.vertices), len(mesh.edges), len(mesh.loops)
    if not corners or any(polygon.loop_total < 3 for polygon in mesh.polygons):
        raise ValueError('Subdivision requires polygonal faces')
    faces = len(mesh.polygons)
    for _ in range(levels):
        vertices, edges, faces = vertices + edges + faces, 2 * edges + corners, corners
        corners = 4 * faces
    other_meshes = {item.data for item in scene.objects if item.type == 'MESH' and item.data != mesh}
    work = vertices + edges + corners
    work += sum(len(item.vertices) + len(item.edges) + len(item.loops) for item in other_meshes)
    if work > 2_000_000 or max(vertices, faces) > 500_000:
        raise ValueError('Subdivision exceeds the mesh growth budget')
    modifier = obj.modifiers.new('Workflow subdivision', 'SUBSURF')
    modifier.levels = levels
    with bpy.context.temp_override(object=obj, active_object=obj):
        if bpy.ops.object.modifier_apply(modifier=modifier.name) != {'FINISHED'}:
            raise ValueError('Subdivision could not be applied')

for op in plan['operations']:
    action=op['op']; name=op.get('id')
    if action in ['create','light','import-glb'] and bpy.data.objects.get(name): raise ValueError('Duplicate object id: '+name)
    if action=='import-glb':
        before=set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=plan['assets'][op['assetId']])
        imported=set(bpy.data.objects)-before
        holder=bpy.data.objects.new(name,None); scene.collection.objects.link(holder)
        for obj in imported:
            if obj.parent is None: obj.parent=holder
        holder.location=op['position']; holder.scale=op['scale']
    elif action=='create':
        {'cube':bpy.ops.mesh.primitive_cube_add,'sphere':bpy.ops.mesh.primitive_uv_sphere_add,'cylinder':bpy.ops.mesh.primitive_cylinder_add}[op['kind']]()
        obj=bpy.context.object; obj.name=name; obj.location=op['position']; obj.scale=op['scale']
    elif action=='transform':
        obj=scene.objects.get(name)
        if obj is None or obj.type not in {'MESH','EMPTY','ARMATURE'} or obj.library:
            raise ValueError('Expected an editable mesh, imported asset root, or armature')
        obj.location=op['position']; obj.rotation_euler=[math.radians(x) for x in op['rotation']]; obj.scale=op['scale']
    elif action in ['material','surface-noise','shape-key','bevel','subdivide','shade']:
        obj=scene.objects.get(name)
        if obj is None or obj.type!='MESH': raise ValueError('Expected existing mesh: '+name)
        if action=='shape-key':
            keys=obj.data.shape_keys
            key=keys.key_blocks.get(op['key']) if keys else None
            if key is None or key==keys.reference_key or obj.data.users!=1 or not keys.use_relative or obj.library:
                raise ValueError('Expected an editable, existing relative non-basis shape key')
            if not key.slider_min<=op['value']<=key.slider_max:
                raise ValueError('Shape value outside the asset range')
            key.value=op['value']
        elif action=='surface-noise':
            if obj.data.users!=1 or obj.library: raise ValueError('Expected a unique editable mesh for material replacement')
            mat=bpy.data.materials.new(name+'-noise-surface'); mat.use_nodes=True
            nodes=mat.node_tree.nodes; links=mat.node_tree.links
            bsdf=nodes.get('Principled BSDF')
            coords=nodes.new('ShaderNodeTexCoord')
            noise=nodes.new('ShaderNodeTexNoise')
            noise.inputs['Scale'].default_value=op['scale']
            noise.inputs['Detail'].default_value=op['detail']
            links.new(coords.outputs['Generated'],noise.inputs['Vector'])
            ramp=nodes.new('ShaderNodeValToRGB')
            ramp.color_ramp.elements[0].color=(*op['low'],1)
            ramp.color_ramp.elements[1].color=(*op['high'],1)
            links.new(noise.outputs['Fac'],ramp.inputs[0])
            links.new(ramp.outputs['Color'],bsdf.inputs['Base Color'])
            bsdf.inputs['Roughness'].default_value=op['roughness']
            bsdf.inputs['Metallic'].default_value=op['metallic']
            if op['bump']>0:
                bump=nodes.new('ShaderNodeBump')
                bump.inputs['Strength'].default_value=op['bump']
                links.new(noise.outputs['Fac'],bump.inputs['Height'])
                links.new(bump.outputs['Normal'],bsdf.inputs['Normal'])
            obj.data.materials.clear(); obj.data.materials.append(mat)
        elif action=='material':
            material=bpy.data.materials.new(name+'-surface'); material.use_nodes=True
            bsdf=material.node_tree.nodes.get('Principled BSDF'); bsdf.inputs['Base Color'].default_value=(*op['color'],1)
            bsdf.inputs['Roughness'].default_value=op['roughness']; bsdf.inputs['Metallic'].default_value=op['metallic']
            obj.data.materials.clear(); obj.data.materials.append(material)
        elif action=='bevel':
            mod=obj.modifiers.new('Workflow bevel','BEVEL'); mod.width=op['width']; mod.segments=op['segments']
        elif action=='subdivide':
            subdivide(obj, op['levels'])
        else:
            for polygon in obj.data.polygons:
                polygon.use_smooth = op['mode'] == 'smooth'
    elif action=='world':
        world=bpy.data.worlds.new('WorkflowWorld'); world.use_nodes=True
        bg=world.node_tree.nodes.get('Background')
        bg.inputs['Color'].default_value=(*op['color'],1)
        bg.inputs['Strength'].default_value=op['strength']
        scene.world=world
    elif action=='join-meshes':
        target=bpy.data.objects.get(name)
        parts=[bpy.data.objects.get(x) for x in op['sources']]
        meshes=[target,*parts]
        if any(o is None or o.type!='MESH' or o.name not in scene.objects or o.modifiers
               or o.parent or o.children or o.data.users!=1 or o.data.shape_keys or o.library for o in meshes):
            raise ValueError('Join requires editable standalone meshes without modifiers, children, or shape keys')
        if sum(len(o.data.vertices) for o in meshes)>500000 or sum(len(o.data.loops) for o in meshes)>1500000:
            raise ValueError('Joined mesh exceeds geometry budget')
        bpy.ops.object.select_all(action='DESELECT')
        for o in meshes: o.select_set(True)
        bpy.context.view_layer.objects.active=target
        if bpy.ops.object.join() != {'FINISHED'}: raise ValueError('Join failed')
    elif action=='camera':
        obj=scene.camera
        if obj is None:
            obj=bpy.data.objects.new('WorkflowCamera',bpy.data.cameras.new('WorkflowCamera')); scene.collection.objects.link(obj); scene.camera=obj
        obj.location=op['position']; direction=Vector(op['target'])-obj.location
        if direction.length<.001: raise ValueError('Camera equals target')
        obj.rotation_euler=direction.to_track_quat('-Z','Y').to_euler(); obj.data.lens=op['lens']
    elif action=='light':
        data=bpy.data.lights.new(name,'AREA'); data.energy=op['energy']; data.color=op['color']; data.shape='DISK'; data.size=op['size']
        obj=bpy.data.objects.new(name,data); scene.collection.objects.link(obj); obj.location=op['position']; obj.rotation_euler=(-obj.location).to_track_quat('-Z','Y').to_euler()
if len(scene.objects)>256: raise ValueError('Project exceeds object budget')
scene.render.engine='CYCLES'; scene.cycles.samples=16; scene.render.resolution_x=256; scene.render.resolution_y=256; scene.render.resolution_percentage=100
scene.render.threads_mode='FIXED'; scene.render.threads=2
chosen='CPU'; available=[]
if plan['device']=='AUTO':
    try:
        prefs=bpy.context.preferences.addons['cycles'].preferences
        for backend in ['METAL','CUDA','HIP','ONEAPI']:
            try:
                prefs.compute_device_type=backend; prefs.get_devices()
                devices=[d for d in prefs.devices if d.type!='CPU']
                if devices:
                    for d in prefs.devices:d.use=d.type!='CPU'
                    available=[d.name for d in devices]; chosen=backend; break
            except Exception: pass
    except Exception: pass
scene.cycles.device='CPU' if chosen=='CPU' else 'GPU'
scene.render.filepath=os.path.join(out,'render.png')
if plan['render']:
    if scene.camera is None: raise ValueError('Render needs camera')
    try:bpy.ops.render.render(write_still=True)
    except Exception:
        if chosen=='CPU':raise
        chosen='CPU-fallback'; scene.cycles.device='CPU'; bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out,'project.blend'), check_existing=False)
u=resource.getrusage(resource.RUSAGE_SELF)
state={'schema':'kingmaker.blender-project-state/1','objects':[{'id':o.name,'type':o.type,'position':list(o.location),'scale':list(o.scale),'dimensions':list(o.dimensions),'vertices':len(o.data.vertices) if o.type=='MESH' else 0,'materials':[m.name for m in o.data.materials if m] if o.type=='MESH' else [],'modifiers':[m.type for m in o.modifiers]} for o in sorted(scene.objects,key=lambda x:x.name)],'device':chosen,'availableGPUs':available,'metrics':{'wallSeconds':time.monotonic()-start,'cpuUserSeconds':u.ru_utime-usage0.ru_utime,'cpuSystemSeconds':u.ru_stime-usage0.ru_stime,'maxRssBytes':u.ru_maxrss if sys.platform=='darwin' else u.ru_maxrss*1024,'inputBlocks':u.ru_inblock-usage0.ru_inblock,'outputBlocks':u.ru_oublock-usage0.ru_oublock,'gpuUtilizationMeasured':False},'rendered':plan['render'],'qualityCertified':False}
json.dump(state,open(os.path.join(out,'state.json'),'w'),indent=2)
