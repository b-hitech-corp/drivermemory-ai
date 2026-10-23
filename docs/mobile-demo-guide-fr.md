# DriverMemory Mobile — guide de démonstration

## 1. Installer la version de test

### Android

1. Ouvrir sur le téléphone le lien privé fourni par EAS.
2. Télécharger le fichier APK puis autoriser ponctuellement l'installation
   depuis le navigateur si Android le demande.
3. Installer et ouvrir **DriverMemory AI**. Expo Go et l'ordinateur ne sont pas
   nécessaires pour cette version.

### iPhone

La version interne iOS ne peut être installée que sur les iPhone enregistrés
avant sa compilation. Ouvrir d'abord le lien d'enregistrement EAS sur l'iPhone,
suivre les étapes demandées, puis utiliser le lien de la nouvelle build iOS.
TestFlight pourra remplacer cette procédure lorsque l'application aura été
configurée dans App Store Connect.

## 2. Ouvrir l'application avec Expo Go pendant le développement

Depuis PowerShell :

```powershell
cd C:\Users\msi\Desktop\DriverMemory\drivermemory-ai\mobile
npm ci
npx expo start --clear
```

Scanner ensuite le QR code avec l'iPhone ou le téléphone Android. Le téléphone
et l'ordinateur doivent pouvoir communiquer sur le même réseau.

## 3. Présenter l'interface sans voiture

1. Parcourir **Get Started** et l'écran des permissions.
2. Sur **Home**, appuyer sur **Load interface demo**.
3. Montrer le score, le dernier trajet, les événements, **Trips**, **Insights**
   et **Profile**.
4. Préciser que le trajet est explicitement marqué comme synthétique et ne peut
   pas être envoyé au backend.

## 4. Enregistrer un vrai trajet

### Préparation

- utiliser un vrai téléphone avec GPS, accéléromètre et gyroscope ;
- fixer le téléphone sur un support rigide ;
- garder DriverMemory ouvert au premier plan ;
- effectuer toute interaction pendant que le véhicule est garé en sécurité.

### Démarrage

1. Ouvrir le menu **☰**, puis **Trip recorder**.
2. Activer **I am safely parked**.
3. Confirmer **The phone is fixed in its support**.
4. Autoriser la collecte locale des mouvements et de la vitesse.
5. Appuyer sur **Enable trip detection**.
6. Attendre environ 8 secondes sans déplacer le téléphone.
7. Lorsque **Ready to start** apparaît, choisir le mode `human` et appuyer sur
   **I am the driver — start trip** avant de commencer à rouler.
8. Conduire sans toucher le téléphone.
9. Une fois garé, appuyer sur **Stop capture**.

## Pourquoi attendre environ 8 secondes ?

Cette attente permet de recevoir plusieurs relevés GPS successifs et de vérifier
que :

- la mesure GPS est récente et suffisamment précise ;
- le téléphone est stable sur son support ;
- le conducteur interagit encore avec l'application pendant que le véhicule est
  arrêté.

Pendant cette préparation, les capteurs sont surveillés localement, mais aucun
trajet conducteur n'est sauvegardé. La sauvegarde commence seulement après
**Start trip**.

## 5. Données recueillies dans le pilote

- horodatage des échantillons ;
- vitesse, cap et précision fournis par le GPS ;
- résumés de l'accéléromètre et du gyroscope entre deux mesures GPS ;
- mode de conduite déclaré par l'utilisateur ;
- clip routier silencieux de 30 secondes maximum, uniquement si la caméra est
  activée.

Le pilote ne conserve pas les coordonnées de l'itinéraire. Plusieurs trajets
peuvent attendre dans la file locale hors ligne. Avec un compte connecté, les
trajets terminés sont synchronisés automatiquement vers l'historique privé ;
les trajets hors ligne sont renvoyés lorsque la connexion revient.

## 6. Obtenir un score visible

Pour éviter un score construit sur quelques secondes de mauvaise mesure, il faut
au minimum :

- un trajet `human` ;
- la confirmation que le téléphone est fixé ;
- environ une minute de trajet ;
- au moins 60 intervalles GPS fiables ;
- au moins 60 % de couverture GPS fiable.

Pour une démonstration réelle, prévoir idéalement un trajet simple de 5 à 10
minutes. Après l'arrêt, ouvrir **Trip Details** et **Insights** pour examiner le
score provisoire, les composantes et les événements possibles.

## 7. Limites à annoncer

- la collecte s'arrête si l'application passe en arrière-plan ;
- le score actuel mesure surtout la régularité du trajet et reste expérimental ;
- les axes du téléphone devront être calibrés par rapport au véhicule ;
- aucune compagnie automobile ou assurance n'est connectée ;
- les mesures du téléphone restent des estimations tant que le montage n'est
  pas calibré ; l'historique serveur conserve la version du score utilisée.
