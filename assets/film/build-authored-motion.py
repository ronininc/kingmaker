"""Compile trusted original, bounded idle/step/turn data into an editable synthetic Blender rig."""
import bpy, json, math, os, sys
from mathutils import Vector, Matrix

plan_path, output = sys.argv[sys.argv.index('--')+1:]
with open(plan_path, encoding='utf-8') as f:
    plan=json.load(f)
if plan['schema']!='kingmaker.creative-motion-plan/1' or not 2<=len(plan['samples'])<=1600:
    raise ValueError('MOTION_PLAN')
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.render.fps=plan['fps']
scene.render.engine='BLENDER_EEVEE'
scene.eevee.taa_render_samples=12
scene.render.resolution_x=640
scene.render.resolution_y=480
scene.render.resolution_percentage=100
scene.view_settings.view_transform='AgX'
scene.frame_start,scene.frame_end=1,len(plan['samples'])
def material(name,color,roughness):
    m=bpy.data.materials.new(name);m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*color,1);p.inputs['Roughness'].default_value=roughness
    return m
ivory=material('Porcelain synthetic body',(.68,.76,.84),.43)
dark=material('Neutral synthetic joints',(.073,.126,.18),.41)
cyan=material('Cobalt demonstration accent',(.055,.27,.43),.31)
floor=material('Bright motion floor',(.72,.78,.82),.51)
rigdata=bpy.data.armatures.new('Fictional sample armature')
rig=bpy.data.objects.new('Bright Chamber Motion Rig',rigdata)
bpy.context.collection.objects.link(rig)
rig.select_set(True);bpy.context.view_layer.objects.active=rig
names=['Root','Pelvis','Spine','Head','UpperArm.L','Forearm.L','UpperArm.R','Forearm.R',
       'Thigh.L','Calf.L','Foot.L','Thigh.R','Calf.R','Foot.R']
bpy.ops.object.mode_set(mode='EDIT')
for name in names:
    b=rigdata.edit_bones.new(name);b.head=(0,0,0);b.tail=(0,1,0)
bpy.ops.object.mode_set(mode='OBJECT')
rig.show_in_front=True
rig.display_type='WIRE'
for b in rig.pose.bones:b.rotation_mode='QUATERNION'
def ellipsoid(name,rx,ry,rz,mat,offset=.50):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16,ring_count=9)
    m=bpy.context.object;m.name='Skin | '+name
    for v in m.data.vertices:
        x,y,z=v.co
        v.co=(x*rx,y*ry+offset,z*rz)
    for p in m.data.polygons:p.use_smooth=True
    m.data.materials.append(mat)
    g=m.vertex_groups.new(name=name);g.add(list(range(len(m.data.vertices))),1,'REPLACE')
    arm=m.modifiers.new('Exact named rig and skin weights','ARMATURE');arm.object=rig
ellipsoid('Pelvis',.212,.47,.132,dark)
ellipsoid('Spine',.236,.56,.147,ivory)
ellipsoid('Head',.109,.47,.108,ivory)
for side in ('L','R'):
    for part,rx,rlen,rz,mat in [
        ('UpperArm',.067,.59,.071,ivory),('Forearm',.057,.61,.052,dark),('Thigh',.093,.58,.088,ivory),
        ('Calf',.070,.59,.065,dark),('Foot',.094,.66,.060,cyan)]:
        ellipsoid(part+'.'+side,rx,rlen,rz,mat)
def fwd(yaw):return Vector((-math.sin(yaw),math.cos(yaw),0))
def right(yaw):return Vector((math.cos(yaw),math.sin(yaw),0))
def shape(bone,a,z):
    u=z-a;length=u.length
    if length<.025:raise ValueError('ZERO_SEGMENT')
    rot=u.to_track_quat('Y','Z').to_matrix().to_4x4()
    scale=Matrix.Diagonal((1,length,1,1))
    p=rig.pose.bones[bone]
    p.matrix_basis=p.bone.matrix_local.inverted() @ Matrix.Translation(a) @ rot @ scale
def knee(hip,ank,forward):
    d=ank-hip;distance=d.length
    n=d.normalized();front=(forward-forward.dot(n)*n).normalized()
    offset=math.sqrt(max(.023**2,.433**2-(distance/2)**2))
    return (hip+ank)/2+front*offset
def apply(x):
    yaw=x['yaw'];r=Vector(x['root']);direction=fwd(yaw);side=right(yaw)
    up=Vector((0,0,1))
    pelvis=r+up*x['pelvisZ'];chest=pelvis+up*.185;neck=chest+up*.341+direction*.033
    # Root horizontal basis is used in the clip metadata/grounding checks.
    shape('Root',r,r+direction)
    shape('Pelvis',pelvis-up*.063,pelvis+up*.08)
    shape('Spine',pelvis+up*.073,neck)
    shape('Head',neck+up*.035,neck+up*.245+fwd(yaw+x['headYaw'])*.026)
    shoulders=right(yaw+x['shoulderYaw'])
    # Swing stays relaxed and symmetric; there are no targeting or impact controls.
    for mult,key,sideName in [(-1,'left','L'),(1,'right','R')]:
        p=x['feet'][key]
        hip=pelvis+side*mult*.121;ank=Vector(p['position']);k=knee(hip,ank,direction)
        toe=ank+fwd(p['heading'])*.213-up*.011
        shape('Thigh.'+sideName,hip,k);shape('Calf.'+sideName,k,ank);shape('Foot.'+sideName,ank,toe)
        arm=chest+up*.214+shoulders*mult*.238
        elbow=arm-up*.253+shoulders*mult*.070+direction*(x['armSwing']*mult*.56)
        wrist=elbow-up*.243+shoulders*mult*.029+direction*(x['armSwing']*mult*.73+.034)
        shape('UpperArm.'+sideName,arm,elbow);shape('Forearm.'+sideName,elbow,wrist)
def action(name,samples):
    rig.animation_data_create();rig.animation_data.action=None
    for i,x in enumerate(samples,1):
        apply(x)
        for p in rig.pose.bones:
            for prop in ('location','rotation_quaternion','scale'):p.keyframe_insert(data_path=prop,frame=i,group=p.name)
    a=rig.animation_data.action;a.name=name;a.use_fake_user=True
    # Dense per-frame keys preserve the authored contact positions frame for frame.
    if hasattr(a,'asset_mark'):a.asset_mark()
    a['motion_scope']='Original fictional visualization; not likeness or anatomical fidelity proof'
    return a
def assert_visible_anchors(samples):
    largest=0.0;planted=0.0;prev=None
    for i,x in enumerate(samples,1):
        scene.frame_set(i)
        evaluated=rig.evaluated_get(bpy.context.evaluated_depsgraph_get())
        result={}
        for key,bname in [('left','Foot.L'),('right','Foot.R')]:
            p=evaluated.matrix_world @ evaluated.pose.bones[bname].head
            e=x['feet'][key]
            largest=max(largest,(p-Vector(e['position'])).length)
            result[key]=(p,e['planted'])
            if prev and prev[key][1] and e['planted']:planted=max(planted,(p-prev[key][0]).length)
        prev=result
    if largest>1e-4 or planted>1e-4:raise ValueError('NATIVE_POSE_MISMATCH')
    return largest,planted
independent=[]
for clip in plan['clips']:
    a=action(clip['id'],plan['clipSamples'][clip['id']])
    a['entry_pose']=clip['entryPose'];a['exit_pose']=clip['exitPose'];a['duration_frames']=clip['frames']
    a['local_forward_metres']=clip['forward'];a['local_yaw_degrees']=math.degrees(clip['yaw'])
    a['blend_frames']=clip['blend']['frames'];a['blend_kind']=clip['blend']['kind']
    error,slide=assert_visible_anchors(plan['clipSamples'][clip['id']])
    independent.append({'id':clip['id'],'frames':clip['frames'],'maxAnchorError':error,'maxPlantedSlide':slide})
combined=action('Virtual Controls | sample permutation',plan['samples'])
combined['controls']=json.dumps(plan['bindings'],sort_keys=True)
combined['captured_sequence']=json.dumps(plan['eventSequence'])
# Verify the combined Armature evaluates on the same planned contact points.
largest,planted=assert_visible_anchors(plan['samples'])
rig['provenance']='Original procedural demonstrator; no reference media, no native worker receipt'
bpy.ops.mesh.primitive_plane_add(size=18);bpy.context.object.name='Ground reference';bpy.context.object.data.materials.append(floor)
world=bpy.data.worlds.new('White cyclorama')
world.use_nodes=True;world.node_tree.nodes.get('Background').inputs[0].default_value=(.77,.83,.90,1)
world.node_tree.nodes.get('Background').inputs[1].default_value=.54;scene.world=world
def lamp(n,l,t,e,c,size):
    data=bpy.data.lights.new(n,'AREA');data.energy=e;data.color=c;data.size=size
    obj=bpy.data.objects.new(n,data);scene.collection.objects.link(obj);obj.location=l
    obj.rotation_euler=(Vector(t)-obj.location).to_track_quat('-Z','Y').to_euler()
lamp('Softbox rough key',(-3,-2,5),(0,0,1),360,(.76,.88,1),4.4)
lamp('Softbox rim',(2,4,4),(0,0,1),220,(1,.88,.74),3.0)
camdata=bpy.data.cameras.new('Three-quarter rig view');camdata.lens=49
cam=bpy.data.objects.new(camdata.name,camdata);scene.collection.objects.link(cam);cam.location=(4.8,-6.8,3.05)
cam.rotation_euler=(Vector((-.18,.69,.83))-cam.location).to_track_quat('-Z','Y').to_euler();scene.camera=cam
scene.frame_set(min(24,scene.frame_end))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(output,'Bright-Chamber-Motion.blend'))
scene.render.filepath=os.path.join(output,'motion-rig-review.png');scene.render.image_settings.file_format='PNG'
bpy.ops.render.render(write_still=True)
print('KINGMAKER_ORIGINAL_MOTION='+json.dumps({'namedActions':[c['id'] for c in plan['clips']],'combinedFrames':len(plan['samples']),
  'independentActions':independent,'maxBlenderFootPositionError':largest,'maxBlenderPlantedFootSlide':planted,'motionQualityCertified':False}))
