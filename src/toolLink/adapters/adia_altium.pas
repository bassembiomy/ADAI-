{ ADIA design link: reads a PCB for ADIA. adapters/altium.ps1 puts a copy of this script and of the board into a private
  folder and starts Altium with RunScriptFile(...|ProcName=Run). The script reads the copy and writes reply.txt there.
  The board of the user is never opened and nothing is saved.

  Identifiers, and where each was seen:
    altium-mcp (coffeenmusic), scripts pcb_utils.pas, other_utils.pas, Altium_API.pas:
      Client.OpenDocument, Client.CloseDocument, Client.ShowDocument, SetModified, FileName, PCBServer.GetPCBBoardByPath,
      BoardIterator_Create, BoardIterator_Destroy, AddFilter_ObjectSet, AddFilter_LayerSet, AddFilter_Method, eProcessAll,
      AllLayers, FirstPCBObject, NextPCBObject, ObjectId, MkSet, eTrackObject, eArcObject, ePadObject, eViaObject,
      eComponentObject, eNetObject, IsKeepout, BoardOutline.BoundingRectangle, LayerStack_V7, FirstLayer, NextLayer,
      CopperThickness, Dielectric, DielectricHeight, DielectricTop, DielectricBottom, MasterLayerStack.SubstackCount,
      LayersInStackCount, SignalLayerCount, TStringList.SaveToFile, ExceptionMessage, StringReplace with rfReplaceAll
    scripts-libraries (ThievingPads.pas, PCBscale.pas): ILayer.IsSignalLayer, Client.GetProductVersion, Width, HoleSize
    Altium "PCB API Design Objects Interfaces" reference
    (www.altium.com/documentation/altium-dxp-developer/pcb-api-design-objects-interfaces-reference):
      IPCB_BoardOutline (inherits IPCB_Polygon), IPCB_Polygon.AreaSize, IPCB_Component.Height, IPCB_Arc.LineWidth
  NOT tried in Altium: see docs/sysmlv2/TOOLS.md. Lengths are written in the internal unit (1 mil = 10000). }

Const
    AdiaFolder = '__ADIA_FOLDER__';

Function AdiaNumber(Value : Double) : String;
Begin
    Result := StringReplace(FloatToStr(Value), ',', '.', MkSet(rfReplaceAll));
End;

Procedure AdiaSave(Lines : TStringList; Name : String);
Begin
    Lines.SaveToFile(AdiaFolder + '\' + Name);
End;

Procedure AdiaObjects(Board : IPCB_Board; Reply : TStringList);
Var
    Iterator   : IPCB_BoardIterator;
    Prim       : IPCB_Primitive;
    Track      : IPCB_Track;
    Arc        : IPCB_Arc;
    Pad        : IPCB_Pad;
    Via        : IPCB_Via;
    Comp       : IPCB_Component;
    Components : Integer;
    Nets       : Integer;
    Vias       : Integer;
    Holes      : Integer;
    MinTrack   : Integer;
    MinHole    : Integer;
    MaxHeight  : Integer;
    Width      : Integer;
    Hole       : Integer;
Begin
    Components := 0;
    Nets := 0;
    Vias := 0;
    Holes := 0;
    MinTrack := 0;
    MinHole := 0;
    MaxHeight := 0;
    Iterator := Board.BoardIterator_Create;
    Iterator.AddFilter_ObjectSet(MkSet(eTrackObject, eArcObject, ePadObject, eViaObject, eComponentObject, eNetObject));
    Iterator.AddFilter_LayerSet(AllLayers);
    Iterator.AddFilter_Method(eProcessAll);
    Prim := Iterator.FirstPCBObject;
    While Prim <> Nil Do
    Begin
        Width := 0;
        Hole := 0;
        If (Prim.ObjectId = eTrackObject) Or (Prim.ObjectId = eArcObject) Then
        Begin
            { Only copper: signal layers. Internal planes are drawn as what is not copper. }
            If (Not Prim.IsKeepout) And ILayer.IsSignalLayer(Prim.Layer) Then
            Begin
                If Prim.ObjectId = eTrackObject Then
                Begin
                    Track := Prim;
                    Width := Track.Width;
                End
                Else
                Begin
                    Arc := Prim;
                    Width := Arc.LineWidth;
                End;
            End;
        End
        Else If Prim.ObjectId = ePadObject Then
        Begin
            Pad := Prim;
            Hole := Pad.HoleSize;
        End
        Else If Prim.ObjectId = eViaObject Then
        Begin
            Via := Prim;
            Vias := Vias + 1;
            Hole := Via.HoleSize;
        End
        Else If Prim.ObjectId = eComponentObject Then
        Begin
            Comp := Prim;
            Components := Components + 1;
            If Comp.Height > MaxHeight Then MaxHeight := Comp.Height;
        End
        Else If Prim.ObjectId = eNetObject Then
            Nets := Nets + 1;

        If (Width > 0) And ((MinTrack = 0) Or (Width < MinTrack)) Then MinTrack := Width;
        If Hole > 0 Then
        Begin
            Holes := Holes + 1;
            If (MinHole = 0) Or (Hole < MinHole) Then MinHole := Hole;
        End;
        Prim := Iterator.NextPCBObject;
    End;
    Board.BoardIterator_Destroy(Iterator);

    Reply.Add('components=' + IntToStr(Components));
    Reply.Add('nets=' + IntToStr(Nets));
    Reply.Add('vias=' + IntToStr(Vias));
    Reply.Add('holes=' + IntToStr(Holes));
    If MinTrack > 0 Then Reply.Add('minTrack=' + IntToStr(MinTrack));
    If MinHole > 0 Then Reply.Add('minHole=' + IntToStr(MinHole));
    If MaxHeight > 0 Then Reply.Add('maxComponentHeight=' + IntToStr(MaxHeight));
End;

Procedure AdiaStack(Board : IPCB_Board; Reply : TStringList);
Var
    Stack     : IPCB_LayerStack_V7;
    Layer     : IPCB_LayerObject;
    Following : IPCB_LayerObject;
    Total     : Integer;
    Substacks : Integer;
Begin
    Stack := Board.LayerStack_V7;
    If Stack = Nil Then Exit;
    Reply.Add('signalLayers=' + IntToStr(Stack.SignalLayerCount));
    Reply.Add('copperLayers=' + IntToStr(Stack.LayersInStackCount));

    { A rigid-flex board has more than one stack and no single thickness. }
    Substacks := 1;
    Try
        Substacks := Board.MasterLayerStack.SubstackCount;
    Except
        Substacks := 1;
    End;
    If Substacks > 1 Then Exit;

    Total := 0;
    Layer := Stack.FirstLayer;
    While Layer <> Nil Do
    Begin
        Following := Stack.NextLayer(Layer);
        Total := Total + Layer.CopperThickness;
        { The last copper layer has no dielectric below it. }
        If Following <> Nil Then Total := Total + Layer.Dielectric.DielectricHeight;
        Layer := Following;
    End;
    { Solder mask on the outer faces. }
    If Stack.DielectricTop <> Nil Then Total := Total + Stack.DielectricTop.DielectricHeight;
    If Stack.DielectricBottom <> Nil Then Total := Total + Stack.DielectricBottom.DielectricHeight;
    If Total > 0 Then Reply.Add('thickness=' + IntToStr(Total));
End;

Procedure AdiaRead(Board : IPCB_Board; Reply : TStringList);
Var
    Box : TCoordRect;
Begin
    Reply.Add('version=' + Client.GetProductVersion);
    Box := Board.BoardOutline.BoundingRectangle;
    Reply.Add('width=' + IntToStr(Box.Right - Box.Left));
    Reply.Add('height=' + IntToStr(Box.Top - Box.Bottom));
    Reply.Add('area=' + AdiaNumber(Board.BoardOutline.AreaSize));
    AdiaStack(Board, Reply);
    AdiaObjects(Board, Reply);
End;

Procedure Run;
Var
    Reply    : TStringList;
    Doc      : IServerDocument;
    Board    : IPCB_Board;
    FileName : String;
    Problem  : String;
Begin
    Reply := TStringList.Create;
    Reply.Add('started');
    AdiaSave(Reply, 'started.txt');
    Reply.Clear;
    Doc := Nil;
    Board := Nil;
    Problem := '';
    Try
        FileName := AdiaFolder + '\board.PcbDoc';
        Doc := Client.OpenDocument('PCB', FileName);
        If (Doc <> Nil) And (PCBServer <> Nil) Then Board := PCBServer.GetPCBBoardByPath(Doc.FileName);
        If (Board = Nil) And (Doc <> Nil) Then
        Begin
            Client.ShowDocument(Doc);
            If PCBServer <> Nil Then Board := PCBServer.GetPCBBoardByPath(Doc.FileName);
        End;
        If Board = Nil Then
            Problem := 'The board could not be opened. Is it made by a newer version of Altium?'
        Else
            AdiaRead(Board, Reply);
    Except
        Problem := ExceptionMessage;
        If Problem = '' Then Problem := 'The script failed';
    End;
    { Only the copy opened here is closed, and it is not saved. }
    Try
        If Doc <> Nil Then
        Begin
            Doc.SetModified(False);
            Client.CloseDocument(Doc);
        End;
    Except
        Reply.Add('closed=0');
    End;
    If Problem <> '' Then
    Begin
        Problem := StringReplace(Problem, #13, ' ', MkSet(rfReplaceAll));
        Problem := StringReplace(Problem, #10, ' ', MkSet(rfReplaceAll));
        Reply.Clear;
        Reply.Add('error=' + Problem);
    End;
    { ADIA reads the file only when this line is there. }
    Reply.Add('end=1');
    AdiaSave(Reply, 'reply.txt');
    Reply.Free;
End;
